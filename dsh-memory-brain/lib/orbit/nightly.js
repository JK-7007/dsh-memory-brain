import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { exportDir } from './portable.js'
import { ROOT, saveNow } from './store.js'
import { consolidateDay } from './consolidate.js'
import { rollupAll } from './rollup.js'
import { warmRecent } from './warm.js'
import { withFileLease, replaceVerified } from './file-transaction.js'

const STATE = join(ROOT, 'nightly-v2.json')
export function nightlyBounds(now = Date.now()) {
  const due = new Date(now)
  due.setHours(23, 0, 0, 0)
  if (+due > now) due.setDate(due.getDate() - 1)
  const next = new Date(due)
  next.setDate(next.getDate() + 1)
  return { due: +due, next: +next }
}
function readState() {
  try {
    const state = JSON.parse(readFileSync(STATE, 'utf8'))
    if (!state || typeof state !== 'object' || Array.isArray(state)) throw new Error('invalid-nightly-state')
    return state
  }
  catch (error) { if (error.code === 'ENOENT') return {}; throw error }
}
// 检查点只有完整写入并读回一致才算成功；写入或核验失败会抛出，由任务槽报告失败。
function checkpoint(state) {
  replaceVerified(STATE, JSON.stringify(state))
}
export function runNightly(now = Date.now(), tasks = {}) {
  const { due } = nightlyBounds(now)
  const custom = tasks && typeof tasks === 'object' ? tasks : {}
  let locked
  try {
    locked = withFileLease(STATE, () => {
      const state = readState()
      const results = {}
      // 先把候选状态写进检查点，成功后才更新内存里的槽位，避免写盘失败却误以为已完成。
      const commit = (slot, result) => {
        const next = { ...state, [slot]: due }
        checkpoint(next)
        state[slot] = due
        results[slot] = result
      }
      try {
        if (!(state.daily >= due)) {
          try {
            const daily = custom.daily ? { fn: custom.daily, args: { now, cutoff: due } }
              : exportDir() ? { fn: consolidateDay, args: { now, cutoff: due } }
              : null
            const result = daily ? daily.fn(daily.args) : { ok: false, skipped: 'no-export-dir' }
            if (result?.ok) commit('daily', result)
            else results.daily = result
          } catch (error) { results.daily = { ok: false, error: error.message } }
        }
        // 先把日结和事件索引备好，再轮到汇总：首轮要读的正是这两样，
        // 放到 rollup 后面会让新会话首轮现算一遍。
        if (!(state.warm >= due)) {
          try {
            const result = (custom.warm ?? warmRecent)({ now, days: 2 })
            // warmRecent 不显式返回 ok，只用 errors 报告失败；自定义任务若显式给出
            // ok，则非 true（尤其 ok:false）同样不得记成功。严格 true 或省略才放行。
            const ok = (result?.ok === undefined || result.ok === true) && !result?.errors?.length
            const reported = { ...result, ok }
            if (ok) commit('warm', reported)
            else results.warm = reported
          } catch (error) { results.warm = { ok: false, error: error.message } }
        }
        if (!(state.rollup >= due)) {
          try {
            // Rollup is itself source-ID idempotent. Persist before acknowledging the slot.
            const result = (custom.rollup ?? rollupAll)(now)
            const ok = Boolean(result?.ok && (custom.flush ?? saveNow)({ allowIdle: true }))
            const reported = { ...result, ok }
            if (ok) commit('rollup', reported)
            else results.rollup = reported
          } catch (error) { results.rollup = { ok: false, error: error.message } }
        }
        // 情绪历史不是默认清理项：只有调用方显式提供任务时才运行；失败只影响本槽，
        // 不写检查点，下一次维护继续重试，也不阻断其它任务。
        if (typeof custom.history === 'function' && !(state.history >= due)) {
          try {
            const result = custom.history()
            if (result?.ok === true) commit('history', result)
            else results.history = result
          } catch (error) { results.history = { ok: false, error: error.message } }
        }
      } catch (error) {
        // 仅 readState/意外编排错误会到这里；不把崩溃的整轮当作成功检查点。
        results.error = { ok: false, error: String(error?.message ?? error) }
      }
      return results
    }, { waitMs: 120 })
  } catch (error) {
    // 与旧接口一致：拿不到夜间锁时不执行任务，返回空值让调用方稍后重试。
    if (error?.code === 'EBUSY') return null
    throw error
  }
  return locked
}
