// Adapter contract: all envelope metadata, including kind and committed,
// must come from an authenticated source reader, never from message text.
const evidenceByKind = new Map([
  ['host-user','host-user'], ['host-agent','host-agent'],
  ['qq-owner','qq-owner-ingress'], ['qq-other','qq-other-ingress'],
  ['qq-accepted','qq-send-accepted'], ['qq-readback','qq-send-readback'],
])
const skip = new Set(['internal-prompt','credential','tool-arguments','draft','attachment'])
export function classifyArchiveIngress(event, grant) {
  if (!event || event.committed !== true) return { status:'retry' }
  // Missing/revoked authority or a mixed-source feed is not a committed exclusion.
  // Stop here so a later valid adapter can retry the same sequence.
  if (!grant || grant.enabled !== true || !grant.source || event.source !== grant.source || !Number.isFinite(grant.from)) return { status:'retry' }
  // The trusted reader must preserve this committed turn disposition on replay.
  // Missing or unknown dispositions stop the cursor, including after restart.
  if (!Object.hasOwn(event, 'turnDisposition')) return { status:'retry' }
  // 已结束但按政策不归档的回合（中断、被拒）用 skipped-turn 明确标记：
  // 它们是「有意不收」，与 private-archive 一样推进游标、不产生行。
  // 不这么标记的话，一个中断回合就会让游标永久卡住，后面所有回合都进不来。
  if (event.turnDisposition === 'private-archive' || event.turnDisposition === 'skipped-turn') return { status:'excluded' }
  if (event.turnDisposition !== 'ordinary') return { status:'retry' }
  if (skip.has(event.kind)) return { status:'excluded' }
  const evidence = evidenceByKind.get(event.kind)
  if (!evidence || typeof event.id !== 'string' || !event.id || typeof event.speakerRef !== 'string' || !event.speakerRef) return { status:'withheld' }
  if (typeof event.text !== 'string' || !event.text.trim()) return { status:'withheld' }
  if (!Number.isFinite(event.at) || !Number.isFinite(new Date(event.at).getTime())) return { status:'withheld' }
  if (event.at < grant.from) return { status:'excluded' }
  const row = {id:event.id,source:event.source,seq:event.seq,at:event.at,evidence,speakerRef:event.speakerRef,text:event.text}
  if (evidence === 'qq-send-readback' && typeof event.replyTo === 'string' && event.replyTo) row.replyTo = event.replyTo
  return {status:'archive',row}
}
