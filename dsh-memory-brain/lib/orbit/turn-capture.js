function textOf(blocks) {
  if (!Array.isArray(blocks)) return ''
  return blocks.filter((block) => block?.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text).join('\n').trim()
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
  let newestTurn = -1
  let lastSeq = -1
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
        active = { turn: data.turn, buffer: { user: [], assistant: [], tools: 0, errors: 0, calls: [], startedAt: Number(time) || 0 } }
        return null
      }
      // 热重载后当前轮可能已经 turn/start 过了，收集器手里没有 active：
      // 事件自带 turn 号且比见过的新，就把这一轮接下来，别把整轮丢掉。
      if (!active && Number.isSafeInteger(data.turn) && data.turn > newestTurn) {
        newestTurn = data.turn
        active = { turn: data.turn, buffer: { user: [], assistant: [], tools: 0, errors: 0, calls: [], startedAt: 0 } }
      }
      if (!active || (type !== 'user/message' && data.turn !== active.turn)) return null
      if (type === 'user/message' && data.turn != null && data.turn !== active.turn) return null
      const { turn, buffer } = active
      if (type === 'turn/end') {
        active = null
        if (data.reason?.kind !== 'completed' && data.reason?.kind !== 'max-tokens') return null
        return { type: 'end', turn, buffer, endedAt: Number(time) || 0 }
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
        return { type: 'tool', turn, buffer }
      }
      if (type === 'tool/result') {
        if (data.error) buffer.errors += 1
        const callId = typeof data.message?.toolCallId === 'string' ? data.message.toolCallId : null
        if (!callId) return null
        const call = buffer.calls.find((item) => item.callId === callId && item.ok === null)
        if (call) call.ok = data.message?.isError === true ? false : true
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
