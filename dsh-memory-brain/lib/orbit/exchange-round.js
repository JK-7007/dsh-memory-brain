/**
 * 12:30 记忆交流：DSH 这一侧的「跑一轮」。
 *
 * 收件端（exchange-inbox.js）只负责读写；这里负责把动作按正确顺序串起来，
 * 让定时器、维护台、离线测试调同一个入口：
 *
 *   1. drainInbox  —— 把桥接投过来的包取出来（同 key 只取一次；坏包记 rejected）
 *   2. acknowledge —— 收下就写 `acknowledged` 回执，桥接看到回执才敢前移水位
 *   3. repairWatermarks —— 若上次回执成功而水位失败，按持久回执补齐水位
 *   4. archiveInbox —— 收件箱攒多了把已确认包挪进 old/（移动不删）
 *
 * 为什么桌面这边**不**造出站包：
 * 主库是桌面和 QQ 共用的一份（同一个 orbit.json），桥接那侧读得到 self 的增量，
 * 两个方向都由它造、都由它投。这边再造一份就是同一批内容到她那儿出现两次，
 * 而且没人消费那份 outbox —— 多一条永远不报错的死路，比少一条更糟。
 *
 * 边界：
 *   · 只读写 `exchange/` 和 `event-index/`，不写主库、不改 uses / lastEffectiveUseAt；
 *   · 失败不抛给调用方：某一步坏了记进 report.errors，下一轮再来。
 */
import { dayKeyOf } from './digest.js'
import { ensureDayIndex } from './event-index.js'
import { exchangePaths, drainInbox, acknowledgeDetailed, repairWatermarks, listOutbox, archiveInbox, readReceipts } from './exchange-inbox.js'
import { exchangeRoot } from './portable.js'

/**
 * 跑一轮交流。
 * @param {object} opts
 * @param {string} [opts.root] 显式 memory-brain 根目录；否则用 MEMORY_BRAIN_EXCHANGE_DIR
 * @param {number} [opts.now]
 * @param {string} [opts.slot='12:30']
 * @param {boolean} [opts.enabled] 桌面调用方显式启用；定时入口须设 MEMORY_BRAIN_EXCHANGE_ENABLED=1
 * @param {number} [opts.limit=12] 一轮最多领取的数量（避免大收件箱一次写太多回执）
 */
export function runExchangeRound({ root, now = Date.now(), slot = '12:30', enabled, limit = 12, io } = {}) {
  if (enabled !== true && process.env.MEMORY_BRAIN_EXCHANGE_ENABLED !== '1') {
    return { slot, day: dayKeyOf(now), taken: 0, acknowledged: 0, staleOutbox: 0, errors: [], skipped: 'exchange-disabled' }
  }
  const report = { slot, day: dayKeyOf(now), taken: 0, acknowledged: 0, rejected: 0, staleOutbox: 0, errors: [] }
  root = exchangeRoot(process.env, root)
  if (!root) { report.errors.push('没有显式配置的交流根目录'); return report }

  // 1) 收：桥接 → 桌面。无效包由 drainInbox 记 rejected，不混进 taken/errors。
  let drained
  try { drained = drainInbox(root, { now, limit, io }) }
  catch (error) { report.errors.push('收件失败：' + String(error?.message ?? error)); drained = { taken: [], rejected: [] } }
  report.taken = drained.taken.length
  report.rejected = Array.isArray(drained.rejected) ? drained.rejected.length : 0
  for (const bundle of drained.taken) {
    let detail
    try {
      detail = acknowledgeDetailed(root, bundle, { now, io })
    } catch (error) {
      detail = { ok: false, created: false, row: null, reason: 'ack-failed', error: String(error?.message ?? error) }
    }
    // 只有这一轮真正新增了 acknowledged 回执的进程才计数；并发重放不重复计数。
    if (detail.created) report.acknowledged += 1
    if (!detail.ok) {
      const label = detail.reason === 'watermark-failed' ? '水位失败' : detail.reason === 'receipt-failed' ? '回执失败' : detail.reason === 'receipt-conflict' ? '回执冲突' : '确认失败'
      report.errors.push(label + '：' + String(detail.error ?? detail.reason ?? 'unknown'))
      if (!detail.row) continue
    }
    // 收下之后顺手确认为什么收得下：当天的索引能读出来就说明没落在半个状态上。
    // 只读，不追加、不改主库。
    try {
      const key = dayKeyOf(bundle.at || now)
      report.lastInboxIndexDay = key
      report.lastInboxIndexOk = Boolean(ensureDayIndex(key, { scope: 'self', viewer: { scope: 'self', chatKey: '' }, now }).entries)
    } catch { /* 索引读不了不影响收件 */ }
  }

  // 2) 用所有已落盘的 acknowledged 回执修复/补齐水位：上次若回执成功而水位写失败，
  //    即使包已被跳过，也能在重放时只推进水位、不重复写回执。
  try {
    const repaired = repairWatermarks(root, { io })
    if (!repaired.ok) report.errors.push('水位修复失败：' + String(repaired.error ?? 'unknown'))
  } catch (error) {
    report.errors.push('水位修复失败：' + String(error?.message ?? error))
  }

  // 3) outbox 里躺着、却没有任何回执的包：正常情况下应该是 0。
  //    不是 0 说明桥接那侧没取走或没投出去，这一项就是排查的入口。
  try {
    const pending = listOutbox(root, 'dsh->qq', { io })
    const acked = new Set(readReceipts(exchangePaths(root).receipts, { io }).map((r) => r.key))
    report.staleOutbox = pending.filter((x) => !acked.has(String(x.payload.key || ''))).length
  } catch { /* 读不了不影响收件 */ }

  // 4) 收件箱太多就归档（移动不删）；只动已 acknowledged 且身份一致的包。
  try {
    const { archived } = archiveInbox(root, { now, io })
    if (archived) report.archived = archived
  } catch (error) {
    report.errors.push('归档失败：' + String(error?.message ?? error))
  }
  return report
}
