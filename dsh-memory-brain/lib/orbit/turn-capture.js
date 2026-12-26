function textOf(blocks) {
  if (!Array.isArray(blocks)) return ''
  return blocks.filter((block) => block?.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text).join('\n').trim()
}

// A failed command need not be a failed tool transport. Only consume a host
// terminal status, never search conversational text for words like “error”.
function terminalExit(data, name) {
  if (Number.isInteger(data.meta?.exitCode)) return data.meta.exitCode
  if (!/^(pwsh|bash|shell|exec_command|job_output)$/.test(name)) return null
  const tail = data.message?.content?.at?.(-1)
  const match = tail?.type === 'text' && typeof tail.text === 'string' &&
    /(?:^|\n)\[exit code: (-?\d{1,10})\]\s*$/i.exec(tail.text.slice(-128))
  return match ? Number(match[1]) : null
}

const identifier = (value, fallback) => typeof value === 'string' && /^[a-zA-Z][a-zA-Z0-9_.-]{0,47}$/.test(value)
  && !/(?:sk[-_]|token[-_]|secret[-_]|\d{6})/i.test(value) ? value : fallback
// DSH durable ToolResultMessage.error.info.code values for calls that did not run
// to completion because of cancellation rather than a tool failure. In 0.3.0-rc.4
// ToolRuntime publishes plain `ABORTED` (after body entry) and
// `ABORTED_BEFORE_DISPATCH` (queued call skipped); approvals also have their own
// cancelled outcome. Keep the older ABORT_ERR/CANCEL spellings accepted by prior
// logs, but do not turn any of these into failure incidents.
const CANCELLED_TOOL_CODES = new Set([
  'ABORT', 'ABORT_ERR', 'ABORTED', 'ABORTED_BEFORE_DISPATCH',
  'CANCEL', 'CANCELED', 'CANCELLED', 'APPROVAL_CANCELLED',
  'TOOL_ABORTED', 'TOOL_CANCELED', 'TOOL_CANCELLED',
  'USER_ABORTED', 'USER_CANCELED', 'USER_CANCELLED',
])
const isCancelledToolCode = (code) => typeof code === 'string' && CANCELLED_TOOL_CODES.has(code.toUpperCase())

function observation(buffer, event, kind, name, code) {
  if (!Number.isSafeInteger(event.seq) || event.seq < 0 || !Number.isSafeInteger(event.time) || event.time <= 0 || event.time > 8.64e15) return
  const row = { seq:event.seq, at:event.time, kind, name:identifier(name,'unknown'), code:identifier(code,'ERROR') }
  ;(buffer.incidents ??= []).push(row)
  return row
}

/**
 * 从工具参数里挑「这次操作落在哪个文件」。
 * 只认明确的路径字段，不从自由文本里猜——纯文本里出现路径不证明真写过东西。
 */
// 只有「本来就会写盘」的工具才算产物候选。
// 光看参数里有没有 path 是不够的：grep/read/glob 的 path 是搜索根或读取目标，
// 把它们记成「写入」会凭空造出没发生过的产物（实测踩过）。
const WRITE_TOOL = /^(write|write_file|writefile|edit|edit_file|multiedit|multi_edit|apply_patch|create_file|append_file|notebook_edit|ops_write|ops_write_files|fs_write|fs_write_file)$/i

function pathFromArguments(name, raw) {
  if (!WRITE_TOOL.test(String(name ?? '').trim())) return null
  if (typeof raw !== 'string' || !raw.trim()) return null
  let parsed
  try {
    parsed = JSON.parse(raw)
  } catch {
    return null
  }
  if (!parsed || typeof parsed !== 'object') return null
  for (const key of ['path', 'file_path', 'filePath', 'target', 'targetPath']) {
    const value = parsed[key]
    if (typeof value === 'string' && value.trim()) return value.trim().slice(0, 300)
  }
  return null
}

// Session v4 identifies direct input by source, not by a turn number on user/message.
// Never infer an input's turn from time alone or create a turn from message fragments.
export function createTurnCollector() {
  let active = null
  const calls = new Map()
  const reported = new Set()
  const lastFailure = new Map()
  // A finish reason `aborted` with a structured failure can be either a caller
  // cancellation or an in-band provider abort. It is a failure attempt only if
  // the turn does not close as cancelled; hold it until the next settlement.
  let pendingAbortedAttempt = null
  let newestTurn = -1
  let lastSeq = -1
  const flushPendingAbortedAttempt = (buffer) => {
    const pending = pendingAbortedAttempt
    pendingAbortedAttempt = null
    if (!pending) return null
    const row = observation(buffer, { seq: pending.seq, time: pending.time }, 'turn', 'turn', pending.code)
    buffer.lastAttempt = row ? pending.code : null
    return row
  }
  return {
    accept(event) {
      const { type, data, seq, time } = event ?? {}
      if (!data || typeof data !== 'object') return null
      if (Number.isSafeInteger(seq)) {
        if (seq <= lastSeq) return null
        lastSeq = seq
      }
      if (type === 'turn/start') {
        if (!Number.isSafeInteger(data.turn) || data.turn < 0 || data.turn <= newestTurn) return null
        newestTurn = data.turn
        calls.clear(); reported.clear(); lastFailure.clear(); pendingAbortedAttempt = null
        active = { turn: data.turn, buffer: { user: [], assistant: [], tools: 0, errors: 0, calls: [], startedAt: Number(time) || 0 } }
        return null
      }
      // 热重载后当前轮可能已经 turn/start 过了，收集器手里没有 active：
      // 事件自带 turn 号且比见过的新，就把这一轮接下来，别把整轮丢掉。
      if (!active && Number.isSafeInteger(data.turn) && data.turn > newestTurn) {
        newestTurn = data.turn
        calls.clear(); reported.clear(); lastFailure.clear(); pendingAbortedAttempt = null
        active = { turn: data.turn, buffer: { user: [], assistant: [], tools: 0, errors: 0, calls: [], startedAt: 0 } }
      }
      if (!active || (type !== 'user/message' && data.turn !== active.turn)) return null
      if (type === 'user/message' && data.turn != null && data.turn !== active.turn) return null
      const { turn, buffer } = active
      if (type === 'turn/end') {
        active = null
        calls.clear(); reported.clear(); lastFailure.clear()
        const reason = data.reason?.kind
        if (reason === 'aborted') {
          // The attempt was interrupted by the same cancellation that closes the
          // turn (user/parent/hook/disposed/legacy). It is not a failed attempt.
          pendingAbortedAttempt = null
        } else {
          // A provider/stream abort that did not become turn cancellation is a
          // failed model attempt; flush it before comparing the terminal reason.
          flushPendingAbortedAttempt(buffer)
        }
        if (reason === 'aborted' && data.reason.reason?.kind === 'user') {
          observation(buffer, event, 'cancel', 'turn', 'USER_CANCELLED')
        } else if (reason === 'error' || reason === 'blocked' || reason === 'interrupted') {
          const code = data.reason.error?.code || (reason === 'error' ? 'ERROR' : reason.toUpperCase())
          // If this is the same failed model attempt, the end is its receipt, not a second attempt.
          if (reason !== 'error' || !buffer.lastAttempt || buffer.lastAttempt !== identifier(code,'ERROR')) {
            observation(buffer, event, 'turn', 'turn', code)
          }
        }
        if (reason !== 'completed' && reason !== 'max-tokens') {
          // No message fragments from failed/cancelled turns leave the collector.
          return buffer.incidents?.length ? { type:'incidents', turn, buffer:{ incidents:buffer.incidents }, endedAt:time } : null
        }
        return { type: 'end', turn, buffer, endedAt: Number(time) || 0 }
      }
      if (type === 'assistant/attempt') {
        const last = Array.isArray(data.stream) ? data.stream.at(-1) : null
        const finish = last?.type === 'chunk' && last.chunk?.type === 'finish' ? last.chunk.reason : null
        if (finish?.kind === 'error') {
          flushPendingAbortedAttempt(buffer)
          const code = identifier(finish.failure?.code,'ERROR')
          buffer.lastAttempt = observation(buffer, event, 'turn', 'turn', code) ? code : null
        } else if (finish?.kind === 'aborted') {
          // Count an earlier in-band aborted attempt before holding this one.
          flushPendingAbortedAttempt(buffer)
          buffer.lastAttempt = null
          pendingAbortedAttempt = { seq, time, code: identifier(finish.failure?.code, 'ERROR') }
        } else {
          flushPendingAbortedAttempt(buffer)
          buffer.lastAttempt = null
        }
        return null
      }
      if (type === 'user/message') {
        const message = data.message ?? data
        if (message.source?.kind !== 'user') return null
        const text = textOf(message.content)
        if (!text) return null
        buffer.user.push(text)
        // 证据索引要能指回宿主事件，所以每条消息各带自己的 seq（拿不到就留 null）。
        if (!Array.isArray(buffer.userSeq)) buffer.userSeq = []
        buffer.userSeq.push(Number.isSafeInteger(seq) ? seq : null)
        // 入站解析要用整段原文（唤醒提示词里的快照），单独留一份，别污染 buffer.user。
        if (!Array.isArray(buffer.prompts)) buffer.prompts = []
        buffer.prompts.push(text)
        // 宿主把提交方 mint 的 requestId 原样回显在 source.rpcId —— 可验证的关联键。
        if (!Array.isArray(buffer.rpcIds)) buffer.rpcIds = []
        buffer.rpcIds.push(typeof message.source?.rpcId === 'string' ? message.source.rpcId : null)
        return { type: 'user', turn, buffer, text }
      }
      if (type === 'assistant/message') {
        flushPendingAbortedAttempt(buffer)
        buffer.lastAttempt = null
        if (data.interrupted) return null
        const text = textOf(data.message?.content)
        if (!text) return null
        buffer.assistant.push(text)
        if (!Array.isArray(buffer.assistantSeq)) buffer.assistantSeq = []
        buffer.assistantSeq.push(Number.isSafeInteger(seq) ? seq : null)
        return { type: 'assistant', turn, buffer, text }
      }
      if (type === 'tool/call') {
        buffer.tools += 1
        // 产物证据：先记下调用，结果到了再配。参数只在能解析出明确路径时才算候选。
        buffer.calls.push({
          callId: typeof data.callId === 'string' ? data.callId : null,
          name: String(data.name ?? ''),
          path: pathFromArguments(data.name, data.arguments),
          seq: Number.isSafeInteger(seq) ? seq : null,
          ok: null,
        })
        const added = buffer.calls.at(-1)
        if (added.callId) calls.set(added.callId, added)
        return { type: 'tool', turn, buffer }
      }
      if (type === 'tool/result') {
        const callId = data.message?.toolCallId ?? data.message?.source?.callId
        if (typeof callId === 'string' && callId) {
          if (reported.has(callId)) return null
          reported.add(callId)
        }
        const call = calls.get(callId)
        const exit = terminalExit(data, call?.name)
        const failed = !!data.error || data.message?.isError === true || data.meta?.ok === false || (exit !== null && exit !== 0)
        if (call) call.ok = !failed
        if (failed && !isCancelledToolCode(data.error?.code)) {
          buffer.errors++
          const row = observation(buffer, event, 'tool', call?.name, exit ? 'EXIT_' + exit : data.error?.code)
          if (row && call?.name) lastFailure.set(call.name, row)
        } else if (!failed && call && data.message && call.seq > lastFailure.get(call.name)?.seq) {
          // Only a later invocation, not an earlier parallel call finishing late.
          lastFailure.get(call.name).laterSuccess = true
          lastFailure.delete(call.name)
        }
        return null
      }
      return null
    },
  }
}

export function collectTurns(events) {
  const collector = createTurnCollector()
  const turns = []
  for (const event of events) {
    const output = collector.accept(event)
    if (output?.type === 'end') turns.push(output)
  }
  return turns
}
