// 把「一个已经结束、已经落盘的回合」变成归档行。
//
// 这里的边界必须由**可信的读法**保证，不能靠消息正文自报：
//   - 只收 turn/end 已出现、且 reason 是 completed / max-tokens 的回合（半途中断的不算归档）；
//   - 只收宿主事件里 source.kind === 'user' 的入站，和 assistant/message 的出站；
//   - 工具参数、内部提示词、凭据一律不进归档；
//   - 游标按**全部**事件的 seq 推进（归档器的设计如此：被排除的事件也要计入游标，
//     否则第一次遇到 tool/call 就会因为跳号停下，永远写不进去）。
//
// 本模块只做「事件 → 每条的处置」的纯映射；写盘由 archive-store 的 append 负责。
const TEXT_OF = (blocks) => Array.isArray(blocks)
  ? blocks.filter((b) => b?.type === 'text' && typeof b.text === 'string').map((b) => b.text).join('\n').trim()
  : ''

const COMPLETED = new Set(['completed', 'max-tokens'])

/**
 * @returns {{ status, events, rows }}
 *   status = committed 时才允许写盘；rows 是真正要归档的行（按 seq 索引）。
 *   events 是**整回合全部事件**，要原样交给 append —— 游标靠它们推进。
 */
export function archiveRowsOfTurn({ sessionId, turn, events, source, from = 0, turnDisposition = 'ordinary' } = {}) {
  if (typeof sessionId !== 'string' || !sessionId) return { status: 'invalid', events: [], rows: [] }
  if (!Number.isSafeInteger(turn) || turn < 0) return { status: 'invalid', events: [], rows: [] }
  if (typeof source !== 'string' || !source) return { status: 'invalid', events: [], rows: [] }
  if (!Array.isArray(events) || !events.length) return { status: 'empty', events: [], rows: [] }

  let sawEnd = false
  const rows = new Map()
  const ordered = []
  for (const event of events) {
    const { seq, type, data } = event ?? {}
    if (!Number.isSafeInteger(seq) || seq < 0) return { status: 'invalid', events: [], rows: [] }
    ordered.push(event)
    if (type === 'turn/end') {
      if (!COMPLETED.has(data?.reason?.kind)) return { status: 'interrupted', events: [], rows: [] }
      sawEnd = true
      continue
    }
    if (sawEnd) return { status: 'invalid', events: [], rows: [] } // end 之后不该再有本回合的事件
    if (type === 'user/message') {
      const message = data?.message ?? data
      if (message?.source?.kind !== 'user') continue
      const text = TEXT_OF(message.content)
      if (!text) continue
      rows.set(seq, {
        source, seq, at: Number(event.time) || 0, evidence: 'host-user', speakerRef: 'owner',
        id: `${sessionId}:${seq}`, text,
      })
      continue
    }
    if (type === 'assistant/message') {
      if (data?.interrupted) continue
      const text = TEXT_OF(data?.message?.content)
      if (!text) continue
      rows.set(seq, {
        source, seq, at: Number(event.time) || 0, evidence: 'host-agent', speakerRef: 'agent',
        id: `${sessionId}:${seq}`, text,
      })
    }
  }
  if (!sawEnd) return { status: 'unfinished', events: [], rows: [] }
  // 早于起点的行丢掉；但事件仍然交给游标推进。
  for (const [seq, row] of rows) if (row.at < from) rows.delete(seq)
  for (const row of rows.values()) if (!row.at) row.at = Date.now()
  // 交给 append 的事件要带上「已提交」、来源与处置块：归档器要求这三项来自可信读法，
  // 而不是消息正文自报。工具类事件映射成 skip 集里的 kind，这样它是「排除」而不是「未知」。
  // 归档器要求 id / speakerRef / text / at 都来自可信读法，不能从正文自报。
  // 所以有行的消息把行上的身份字段补进去；没有行的（工具、turn/start）只带 kind 让它被「排除」。
  const annotated = ordered.map((event) => {
    const row = rows.get(event.seq)
    const base = {
      ...event, source, committed: true, turnDisposition, kind: KIND_OF(event.type),
      // 归档器按 at 判「早于起点」，必须给一个数字；宿主事件用的是 time。
      at: Number(event.time) || 0,
    }
    return row ? { ...base, id: row.id, speakerRef: row.speakerRef, text: row.text } : base
  })
  return { status: 'committed', events: annotated, rows, turnDisposition }
}

const KIND_OF = (type) => type === 'user/message' ? 'host-user'  : type === 'assistant/message' ? 'host-agent'
  : type === 'tool/call' || type === 'tool/result' ? 'tool-arguments'
  : 'internal-prompt'
