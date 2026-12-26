// 把「一个已经结束、已经落盘的回合」变成归档行。
//
// 这里的边界必须由**可信的读法**保证，不能靠消息正文自报：
//   - 只收 turn/end 已出现、且 reason 是 completed / max-tokens 的回合（半途中断的不算归档）；
//   - 只收宿主事件里 source.kind === 'user' 的入站，和 assistant/message 的出站；
//   - 工具参数、内部提示词、凭据一律不进归档；
//   - 游标按**全部**事件的 seq 推进（归档器的设计如此：被排除的事件也要计入游标）。
//
// V4 的 user/message.data 直接就是 UserMessage；旧版把它放在 data.message。
// 两种形状都在这里归一，且只留下归档器需要的短字段：工具参数 / 结果的大对象不会
// 被带进待提交批次。本模块只做纯映射，写盘由 archive-store 的 append 负责。
const TEXT_OF = (blocks) => Array.isArray(blocks)
  ? blocks.filter((b) => b?.type === 'text' && typeof b.text === 'string').map((b) => b.text).join('\n').trim()
  : ''

const COMPLETED = new Set(['completed', 'max-tokens'])

/** 只有 completed / max-tokens 是完整、可归档的回合收尾。 */
export function isCompletedArchiveTurn(reason) {
  return COMPLETED.has(reason?.kind)
}

const KIND_OF = (type) => type === 'user/message' ? 'host-user' : type === 'assistant/message' ? 'host-agent'
  : type === 'tool/call' || type === 'tool/result' ? 'tool-arguments'
  : 'internal-prompt'

/**
 * 把一个回合内事件压成归档器可核验的最小记录（暂定 ordinary 处置）。
 * 返回值不是原始宿主事件：不保留 data / 工具参数 / 工具结果等大对象。
 */
export function compactArchiveEvent({ sessionId, source, event } = {}) {
  const { seq, type, data } = event ?? {}
  const rawAt = event?.time
  // 宿主事件时间必须是有效的 Unix 毫秒数；缺失/无效时不允许用当前时间伪造，
  // 否则一条旧消息可能被改成“现在”而穿过 from 起点。此类正文只作 withheld 推进游标。
  const validTime = typeof rawAt === 'number' && Number.isFinite(rawAt) && rawAt >= 0
    && Number.isFinite(new Date(rawAt).getTime())
  const at = validTime ? rawAt : 0
  const base = { seq, source, committed: true, turnDisposition: 'ordinary', kind: KIND_OF(type), at }

  if (type === 'user/message') {
    // V4: data = UserMessage；历史形状: data.message = UserMessage。
    const message = data?.message ?? data
    if (message?.source?.kind !== 'user') return base
    const text = TEXT_OF(message.content)
    if (!text || !validTime) return base
    return {
      ...base, at, id: `${sessionId}:${seq}`, speakerRef: 'owner', text,
    }
  }
  if (type === 'assistant/message') {
    if (data?.interrupted) return base
    const text = TEXT_OF(data?.message?.content)
    if (!text || !validTime) return base
    return {
      ...base, at, id: `${sessionId}:${seq}`, speakerRef: 'agent', text,
    }
  }
  return base
}

/**
 * @returns {{ status, events, rows }}
 *   status = committed 时才允许写盘；rows 是真正要归档的行（按 seq 索引）。
 *   events 是整回合全部事件的精简批注，要交给 append —— 游标靠它们推进。
 */
export function archiveRowsOfTurn({ sessionId, turn, events, source, from = 0, turnDisposition = 'ordinary' } = {}) {
  if (typeof sessionId !== 'string' || !sessionId) return { status: 'invalid', events: [], rows: [] }
  if (!Number.isSafeInteger(turn) || turn < 0) return { status: 'invalid', events: [], rows: [] }
  if (typeof source !== 'string' || !source) return { status: 'invalid', events: [], rows: [] }
  if (!Array.isArray(events) || !events.length) return { status: 'empty', events: [], rows: [] }

  let sawEnd = false
  let sawStart = false
  const rows = new Map()
  const annotated = []
  for (const event of events) {
    const { seq, type, data } = event ?? {}
    if (!Number.isSafeInteger(seq) || seq < 0) return { status: 'invalid', events: [], rows: [] }
    if (type === 'turn/start') {
      if (sawStart || !Number.isSafeInteger(data?.turn) || data.turn < 0 || data.turn !== turn) {
        return { status: 'invalid', events: [], rows: [] }
      }
      sawStart = true
    }
    if (type === 'turn/end') {
      if (sawEnd || !Number.isSafeInteger(data?.turn) || data.turn !== turn) {
        return { status: 'invalid', events: [], rows: [] }
      }
      if (!isCompletedArchiveTurn(data?.reason)) return { status: 'interrupted', events: [], rows: [] }
      sawEnd = true
    } else if (sawEnd) {
      return { status: 'invalid', events: [], rows: [] } // end 之后不该再有本回合的事件
    }

    const compact = compactArchiveEvent({ sessionId, source, event })
    compact.turnDisposition = turnDisposition
    if (compact.id && compact.speakerRef && compact.text) {
      const row = {
        id: compact.id,
        source,
        seq,
        at: compact.at,
        evidence: compact.speakerRef === 'owner' ? 'host-user' : 'host-agent',
        speakerRef: compact.speakerRef,
        text: compact.text,
      }
      if (row.at >= from) rows.set(seq, row)
      else {
        // 早于起点的行不归档；去掉行字段后由归档器作为已处置（不落行）推进游标。
        delete compact.id
        delete compact.speakerRef
        delete compact.text
      }
    }
    annotated.push(compact)
  }
  if (!sawEnd) return { status: 'unfinished', events: [], rows: [] }
  return { status: 'committed', events: annotated, rows, turnDisposition }
}
