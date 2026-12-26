/**
 * 记录全部对话：监听 host 的 session/event，把每一轮压成一颗新的记忆行星。
 *
 *   user/message + assistant/message → 本轮缓冲，按需追加调试元数据，不追加原始流水
 *   turn/end                         → 压成 ep:<sessionId>:<turn> 这颗行星
 *
 * 顺手做「再巩固」：如果这一轮提到了某篇已入库文档的标题（≥8 字），那颗星就被点亮一次。
 */
import { appendJournal, getAtom, insertAtom, listAtoms, touchAtom, ROOT, saveNow, getPersistedAtom } from './store.js'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { cleanText, gistOf, keywordsOf, titleOf } from './text.js'
import * as P from './params.js'
import { touchSelfHeart } from './heart-self.js'
import { SINGLE_IDENTITY, scopeOfRuntimeSession, chatKeyOfAtom, isChatScopedKind } from './scope.js'
import { createTurnCollector } from './turn-capture.js'
import { recordFailures, recordMaintenance } from './failures.js'
import { shadowTurn } from './evidence.js'
import { captureProjectEvidence } from './projects.js'
import { dedupeInbound, inboundFromSnapshot, inboundLines, inboundProof, readSnapshot } from './inbound.js'
import { chatKeyOfSession } from './chat-map.js'
import { findEchoes } from './embed.js'
import { modelMemory } from './model-memory.js'
import { touchSelf } from './room.js'
import { markTurnEnd, trackRecall, noteReply, noteTurnStart, setCurrentTurn, takePending } from './trace.js'

/**
 * 语义回声只更新热度，寿命锚点留给手动复习。
 */
function reviveEchoes(text, sessionId, scope) {
  const body = String(text || '').trim()
  if (body.length < 4) return
  // 用实际唤回时刻，旧事件的时间戳不可让如今的灰烬重获资格。
  const now = Date.now()
  // 唤回也是写：谁把这条灰烬重新点亮，等于改了它的保有期。
  // 所以这里必须和读一样按聊天分——A 群的一句话不能把 B 群的往事续命。
  const chat = scope === 'her' ? chatKeyOfSession(sessionId) : ''
  const drifted = listAtoms()
    .filter((atom) => !(atom.kind === 'episode' && atom.session === sessionId))
    .map((atom) => modelMemory(atom, now))
    .filter((atom) => atom?.zone === 'dissipating' && atom.scope === scope)
    .filter((atom) => scope !== 'her' || !isChatScopedKind(atom) || (chat && atom.chatKey === chat))
  if (!drifted.length) return
  const hits = findEchoes(body, drifted, { limit: 2, scope })
  for (const hit of hits) {
    const current = modelMemory(getAtom(hit.atom.id))
    if (current?.zone === 'dissipating' && current.scope === scope
      && (scope !== 'her' || !isChatScopedKind(current) || (chat && current.chatKey === chat))) touchAtom(current.id, 'echo')
  }
}

// 按 sessionId 存收集器。宿主每轮递过来的 session 都是同一个 id 的新包装对象，
// 用对象当键（WeakMap）turn/start 与 turn/end 永远配不上，一轮也压不出来。
const collectors = new Map()
const COLLECTOR_LIMIT = 200
function collectorOf(sessionId) {
  let collector = collectors.get(sessionId)
  if (!collector) {
    collector = createTurnCollector()
    collectors.set(sessionId, collector)
    if (collectors.size > COLLECTOR_LIMIT) collectors.delete(collectors.keys().next().value)
  }
  return collector
}
/** 已存在的文档标题（用于跨系统点灯），由 refreshTitles 维护 */
let docTitles = []

const CONTEXT_FILE = join(ROOT, 'context-usage.json')

/** 把最近一次的 usage 落盘：面板右上角那个「上下文用了多少」的环就是读它 */
export function rememberContextUsage(usage, model) {
  if (!usage) return
  const pick = (...keys) => {
    for (const key of keys) {
      const value = Number(usage[key])
      if (Number.isFinite(value) && value > 0) return value
    }
    return 0
  }
  const used = pick('inputTokens', 'input_tokens', 'promptTokens', 'prompt_tokens', 'totalTokens', 'total_tokens')
  if (!used) return
  const record = { used, model: model || '', at: Date.now() }
  try {
    mkdirSync(ROOT, { recursive: true })
    writeFileSync(CONTEXT_FILE, JSON.stringify(record))
  } catch {}
  contextUsage = record
}

let contextUsage = null

export function readContextUsage() {
  if (contextUsage) return contextUsage
  try { contextUsage = JSON.parse(readFileSync(CONTEXT_FILE, 'utf8')) } catch { contextUsage = null }
  return contextUsage
}

export function refreshTitles(atoms) {
  // 只缓存候选 ID；标题和当前资格在触发之前重新计算，旧缓存不会唤回灰烬。
  docTitles = atoms.filter((atom) => atom.kind === 'document').map((atom) => atom.id)
}

function importanceOf(buffer, text) {
  const lengthScore = Math.min(0.25, text.length / 6000)
  const toolScore = Math.min(0.15, buffer.tools * 0.03)
  const errorScore = buffer.errors > 0 ? 0.1 : 0
  return Math.round(Math.min(1, 0.45 + lengthScore + toolScore + errorScore) * 100) / 100
}

/** 从一轮对话的原料生成一颗对话行星（backfill 也复用它，保证两条路径口径一致） */
export function makeEpisode(sessionId, turn, buffer, endedAt, trustedScope) {
  const assistantText = buffer.assistant.join('\n').trim()
  const scope = trustedScope
  if (scope !== 'self' && scope !== 'her') return null
  // QQ 侧的 user/message 是桥接拼的唤醒提示词，真人原话在【本次消息快照】里。
  // 只认快照里逐条带 messageId/seq 的消息级凭据，不按时间窗去猜（旧 said.jsonl 的错法）。
  let inbound = []
  let chatKey = ''
  if (scope === 'her') {
    // 「哪个聊天」只认桥接侧的会话映射：qq-bridge 在写 sessions.json 时把
    // key → sessionId 同步到 session-chat.json。不从提示词正文里读——
    // 正文是可以被群友复述的东西，读到就等于让别人指定归属。
    chatKey = chatKeyOfSession(sessionId)
    if (!chatKey) return null
    for (const prompt of Array.isArray(buffer.prompts) ? buffer.prompts : []) {
      const snapshot = readSnapshot(prompt)
      if (snapshot) inbound = inbound.concat(inboundFromSnapshot(snapshot, chatKey))
    }
    inbound = dedupeInbound(inbound)
  }
  const userText = scope === 'self'
    ? buffer.user.join('\n').trim()
    : inboundLines(inbound).join('\n').trim()
  if (!assistantText || !userText) return null
  const who = SINGLE_IDENTITY
  // 桌面真人消息按事件角色署名。正文里的旧唤醒前缀不是说话人凭据。
  const saidBy = '主人'
  const body = [
    // her 的入站行自带「主人：/群友××：」前缀，不再套一层 saidBy。
    userText ? (scope === 'her' ? userText : saidBy + '说：' + userText) : '',
    assistantText ? who + '回答：' + assistantText : '',
  ].filter(Boolean).join('\n\n')
  const text = cleanText(body, P.MAX_TEXT)
  if (text.length < 12) return null
  // 原话单独留一份：清洗会去掉代码块/链接、还会截到 4000 字，她要「翻原话」时读这一栏。
  const raw = body.slice(0, P.MAX_RAW)

  return {
    id: `ep:${sessionId}:${turn}`,
    kind: 'episode',
    title: titleOf(userText || assistantText, 60) || `会话 ${String(sessionId).slice(0, 8)} 第 ${turn} 轮`,
    text,
    raw,
    gist: gistOf(userText || assistantText || text, P.GIST_CHARS),
    keywords: keywordsOf(text),
    createdAt: buffer.startedAt || endedAt,
    lastUsedAt: endedAt,
    uses: 1,
    importance: importanceOf(buffer, text),
    session: String(sessionId),
    scope,
    // 来源聊天：QQ 的 private:/group:。桌面为空，隔离只看 QQ 这一侧。
    chatKey,
    source: {
      sessionId,
      originVersion: 16, originScope: scope,
      turn,
      kind: 'episode',
      ...(chatKey ? { chatKey } : {}),
      // 入站凭据：用于复查发送者及消息；桌面侧为空数组。
      inbound: scope === 'her' ? inboundProof(inbound) : [],
    },
  }
}

/** 一轮里被提到的旧文档 → 那颗星被重新调用，往安全区走 */
function relightMentioned(text, scope, sessionId = '') {
  if (!docTitles.length) return 0
  let touched = 0
  const now = Date.now()
  // 点灯同样是写：被谁提到、就算谁唤回来了。文档原文按聊天隔离，
  // 这里必须跟着隔离走，否则 B 群一句无关的话能把 A 群私人文书续命。
  const chat = scope === 'her' ? chatKeyOfSession(sessionId) : ''
  for (const id of docTitles) {
    const doc = modelMemory(getAtom(id), now)
    if (doc?.scope !== scope || doc.kind !== 'document' || doc.title.length < 8) continue
    if (scope === 'her' && (!chat || doc.chatKey !== chat)) continue
    if (text.includes(doc.title.slice(0, P.MENTION_PREFIX))) {
      touchAtom(id, 'mention')
      touched += 1
    }
  }
  return touched
}

/**
 * 旧工作区键：仅给失败归组、兼容旧的单会话证据。项目接续另用显式项目 ID。
 */
export function projectKeyOfSession(session) {
  const cwd = session?.header?.cwd
  if (typeof cwd !== 'string' || !/^[A-Za-z]:[\\/]/.test(cwd)) return null
  return cwd.replace(/[\\/]+$/, '').toLowerCase()
}

function logIncidents(session, binding, result, linked) {
  if (!result.buffer.incidents?.length) return
  const viewer = binding === 'desktop' ? {scope:'self',chatKey:''} : {scope:'her',chatKey:binding}
  const receipt = recordFailures(viewer,session.id,[{
    turn:result.turn,incidents:result.buffer.incidents,linked,
  }],projectKeyOfSession(session))
  if (!receipt.ok) console.warn('[memory-brain] 失败记录未确认：',receipt.code)
}

function handle(session, event, monitor, config) {
  const scope = scopeOfRuntimeSession(session)
  if (!scope || !session?.id) { if (session?.id) collectors.delete(session.id); return }
  const sessionId = String(session.id)
  const binding = scope === 'self' ? 'desktop' : chatKeyOfSession(sessionId)
  if (!binding) { collectors.delete(sessionId); return }
  const collector = collectorOf(sessionId)
  if (event?.type === 'turn/start') collector.binding = binding
  if (collector.binding !== binding) { collectors.delete(sessionId); return }
  if (event?.type === 'turn/start') {
    // 记下「现在是第几轮」，检索轨迹的计数用它对齐；
    // 同一轮里的工具调用、自动关联都落到同一个轮次键上。
    const turn = Number(event?.data?.turn)
    if (Number.isSafeInteger(turn) && turn >= 0) {
      setCurrentTurn(sessionId, turn)
      // 新一句一开始就立一条「这一轮」的轨迹，桌面和 QQ 都立。
      // 不立的话面板永远停在上一轮那条线上，看起来就是「显示的都是上一句」，
      // 或者干脆像「这个人的轨道连不上了」。立起来之后这一轮是活的：
      // 检索到的命中随时补进来；一直没检索到，就如实写「这一轮没有检索」。
      try {
        const key = noteTurnStart({ sessionId, scope, chatKey: chatKeyOfSession(sessionId) || '', turn, at: Number(event.time) || Date.now() })
        if (scope === 'self') monitor?.begin(sessionId, key,turn)
      } catch {}
      if (scope === 'her') {
        const chatKey = chatKeyOfSession(sessionId)
        // 桥接把「这一轮拼进提示词的命中 ID」写在待领取表里。
        // 只有提示词真的被接受（走到 turn/start）才领取，桌面不领取。
        const pending = takePending(chatKey)
        if (pending && Array.isArray(pending.ids) && pending.ids.length) {
          trackRecall({ sessionId, scope, chatKey, turn, source: 'auto', ids: pending.ids, at: Number(event.time) || Date.now() })
        }
      }
    }
  }
  const result = collector.accept(event)
  const data = event?.data ?? {}
  if (scope==='self' && event?.type==='user/message') monitor?.admitted?.(session,(data.message??data).source,event.seq)
  if (scope==='self' && result) {
    try {
      const flag=config?.debugJournal
      if ((flag?.get?.()??flag)===true) {
        const t=['end','incidents'].includes(result.type)?'turn-end':result.type
        const receipt=appendJournal(sessionId,{t,turn:result.turn,seq:event.seq,step:data.step,at:event.time,text:result.text,
          name:data.name,args:t==='tool'?data.arguments:undefined,kind:data.reason?.kind},true)
        if (!receipt.ok) recordMaintenance('journal','WRITE_FAILED')
      }
    } catch { console.warn('[memory-brain] 本次调试流水未写入') }
  }
  if (scope === 'self' && event?.type === 'assistant/message') {
    try { rememberContextUsage(data.usage, data.message?.model) } catch {}
    try { monitor?.usage(sessionId, data.usage, Number(event.time) || Date.now(),event.seq,data.turn) } catch {}
  }
  if (!result || result.type === 'incidents') {
    // Interrupted/failed turns are not captured as memories, but should stop the scan.
    if (event?.type === 'turn/end' && Number.isSafeInteger(data.turn)) {
      if (scope==='self') monitor?.finish?.(sessionId,data.turn,false)
      if (result) logIncidents(session,binding,result,false)
      markTurnEnd({ sessionId, scope, chatKey: chatKeyOfSession(sessionId) || '', turn: data.turn, at: Number(event.time) || Date.now() })
    }
    return
  }
  const { type, turn, buffer, text } = result
  const time = Number(event.time) || Date.now()
  if (type === 'user' && scope === 'self') {
    // Only accepted user events may select a project. Multiple subjects in one
    // turn cannot safely confer one project on the whole episode.
    try { buffer.projectId=monitor?.subject?.(session,buffer.user.join('\n')) || null } catch { buffer.projectId=null }
    try { touchSelfHeart(text, time) } catch {}
    try { touchSelf('在听主人说话', '👂') } catch {}
    try { reviveEchoes(text, sessionId, scope) } catch {}
  } else if (type === 'user' && scope === 'her') {
    // 身份不在这里登记：桥接写 sessions.json 时已经同步好映射（session-chat.json）。
    // 正文里的【会话键】只当作提示词的一部分，绝不拿它定归属。
  } else if (type === 'assistant' && scope === 'self') {
    try { monitor?.answered?.(session,turn,time) } catch { recordMaintenance('capture','UNCONFIRMED_DELIVERY') }
    try { touchSelf('刚说完话', '💬') } catch {}
  } else if (type === 'tool' && scope === 'self') {
    try { touchSelf('在改东西', '🛠') } catch {}
  } else if (type === 'end') {
    // 回复真的发出去之后，轨迹右端才允许点亮。检索发生了但没回复，那边保持不亮。
    // 桌面这一轮结束 = 回复已经交给界面，可以直接点亮；
    // QQ 那侧「模型跑完一轮」不等于消息真的发出去了（静默回合、外发失败都会结束一轮），
    // 所以不在领聊天键上点亮，等桥接确认外发再补（QQ 轨迹显示本来也是下一阶段的事）。
    try {
      const chatKey = chatKeyOfSession(sessionId)
      // 这一轮到此为止：面板据此把「正在检索」收口成「这一轮没有检索」。
      markTurnEnd({ sessionId, scope, chatKey: chatKey || '', turn, at: time })
      if (scope === 'self' && !chatKey) noteReply({ sessionId, scope, chatKey: '', turn, at: time })
    } catch {}
    const episode = makeEpisode(sessionId, turn, buffer, time, scope)
    const projectId=scope==='self' && buffer.projectId && monitor?.projectFor?.(session)===buffer.projectId ? buffer.projectId : null
    if (scope==='self') monitor?.finish?.(sessionId,turn,!!episode)
    if (episode && projectId) {
      episode.source.projectId=projectId
      // Record event locations, not another copy of message text. An assistant
      // echo of a quote is never proof that it originated in the user span.
      let start='主人说：'.length
      episode.source.userSpans=buffer.user.map((line,i)=>{
        const span={seq:buffer.userSeq?.[i]??null,start,length:line.length}
        start+=line.length+1;return span
      })
    }
    const created = episode && insertAtom(episode)
    logIncidents(session,binding,result,!!episode)
    if (created) relightMentioned(episode.text, scope, sessionId)
    if (scope !== 'self' || !episode) return
    // Only an explicitly registered project enables the new evidence path.
    // Commit the main source first: a pending/stale insert is not a witness.
    try {
      const projectKey = projectId || projectKeyOfSession(session)
      if (!projectKey) return
      if (projectId) {
        if (!created) return
        const stored=saveNow() && getPersistedAtom(episode.id)
        if (!stored || stored.source?.projectId!==projectId || stored.text!==episode.text || stored.editedAt || stored.forgotten) {
          recordMaintenance('capture','UNCONFIRMED_SOURCE');return
        }
      }
      // 证据要能指回宿主事件：每条消息带着自己的 seq、工具调用带着配对结果一起过去。
      // 不能只传「最后一条」的 seq，否则同回合前一句的定稿会被指到后一句上。
      const input={
        sessionId,
        viewer: { scope, chatKey:'' },
        turn,
        scope,
        projectKey,
        projectBound:!!projectId,
        userLines: buffer.user,
        assistantLines: buffer.assistant,
        userSeq: buffer.userSeq,
        assistantSeq: buffer.assistantSeq,
        calls: buffer.calls,
        time,
      }
      const receipt=projectId ? captureProjectEvidence(session,input) : shadowTurn(input)
      if (projectId && (receipt?.skipped || receipt?.ok===false)) recordMaintenance('capture','EVIDENCE_FAILED')
    } catch { if (projectId) recordMaintenance('capture','EVIDENCE_FAILED') }
  }
}

/**
 * 挂载采集。返回是否挂上 —— 监听器注册失败时插件其它功能照常工作。
 */
export function attachCapture(ctx, monitor = null, config = {}) {
  try {
    ctx.effect(() => () => collectors.clear(), 'memory-brain: release turn buffers')
    ctx.on('session/event', (session, event) => {
      try {
        handle(session, event, monitor, config)
      } catch (error) {
        if (scopeOfRuntimeSession(session)==='self') recordMaintenance('capture')
        console.warn('[memory-brain] capture 处理事件失败：', error?.message ?? error)
      }
    })
    if (monitor?.claim) ctx.on('agent/inbox/claimed',payload=>{
      try { monitor.claim(payload) } catch { /* no verified preview: wait for committed messages */ }
    })
    return true
  } catch (error) {
    console.warn('[memory-brain] 无法监听 session/event：', error?.message ?? error)
    return false
  }
}
