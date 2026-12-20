import { readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { exportDir } from './portable.js'
import { ROOT, saveNow, withStoreFileLock } from './store.js'
import { consolidateDay } from './consolidate.js'
import { rollupAll } from './rollup.js'
import { warmRecent } from './warm.js'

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
  try { return JSON.parse(readFileSync(STATE, 'utf8')) }
  catch (error) { if (error.code === 'ENOENT') return {}; throw error }
}
function checkpoint(state) {
  const temporary = STATE + '.' + randomUUID() + '.tmp'
  try { writeFileSync(temporary, JSON.stringify(state), { flag: 'wx' }); renameSync(temporary, STATE) }
  finally { try { unlinkSync(temporary) } catch {} }
}
export function runNightly(now = Date.now(), tasks = {}) {
  const { due } = nightlyBounds(now)
  return withStoreFileLock(STATE + '.lock', () => {
    const state = readState()
    const results = {}
    if (!(state.daily >= due)) {
      try {
        const daily = tasks.daily ? { fn: tasks.daily, args: { now, cutoff: due } }
          : exportDir() ? { fn: consolidateDay, args: { now, cutoff: due } }
          : null
        const result = daily ? daily.fn(daily.args) : { ok: false, skipped: 'no-export-dir' }
        results.daily = result
        if (result.ok) { state.daily = due; checkpoint(state) }
      } catch (error) { results.daily = { ok: false, error: error.message } }
    }
    // 先把日结和事件索引备好，再轮到汇总：首轮要读的正是这两样，
    // 放到 rollup 后面会让新会话首轮现算一遍。
    if (!(state.warm >= due)) {
      try {
        const result = (tasks.warm ?? warmRecent)({ now, days: 2 })
        const ok = !result?.errors?.length
        results.warm = { ...result, ok }
        if (ok) { state.warm = due; checkpoint(state) }
      } catch (error) { results.warm = { ok: false, error: error.message } }
    }
    if (!(state.rollup >= due)) {
      try {
        // Rollup is itself source-ID idempotent. Persist before acknowledging the slot.
        const result = (tasks.rollup ?? rollupAll)(now)
        const ok = result.ok && (tasks.flush ?? saveNow)({ allowIdle: true })
        results.rollup = { ...result, ok }
        if (ok) { state.rollup = due; checkpoint(state) }
      } catch (error) { results.rollup = { ok: false, error: error.message } }
    }
    return results
  })
}
