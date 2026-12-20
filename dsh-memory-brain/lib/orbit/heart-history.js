import fs from 'node:fs'
import { join } from 'node:path'
import { heartHistoryDir } from './portable.js'

/**
 * 心境的体检记录：每隔几分钟采一次样，留 7 天，前端用它画曲线、拖进度条回看。
 * 一颗心一个文件：heart-history-self.jsonl / heart-history-her.jsonl
 */

const DIR = heartHistoryDir()
const FILES = {
  self: join(DIR, 'heart-history-self.jsonl'),
  her: join(DIR, 'heart-history-her.jsonl'),
}

const SAMPLE_GAP_MS = 5 * 60 * 1000
const KEEP_MS = 8 * 24 * 60 * 60 * 1000

const lastWrite = { self: 0, her: 0 }

export function historyPath(scope) {
  return FILES[scope] || FILES.self
}

/** 记一条；同一分钟内的重复调用会被吞掉，避免刷屏 */
export function recordSample(scope, heart, now = Date.now()) {
  const key = FILES[scope] ? scope : 'self'
  if (now - (lastWrite[key] || 0) < SAMPLE_GAP_MS) return false
  lastWrite[key] = now
  const line = JSON.stringify({
    at: now,
    mode: heart?.mode || 'calm',
    blame: Math.round((Number(heart?.blame) || 0) * 10) / 10,
    drives: heart?.drives || {},
  })
  try {
    fs.mkdirSync(DIR, { recursive: true })
    fs.appendFileSync(FILES[key], line + '\n')
    return true
  } catch {
    return false
  }
}

function parseLines(file, since) {
  let raw = ''
  try {
    raw = fs.readFileSync(file, 'utf8')
  } catch {
    return []
  }
  const out = []
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue
    try {
      const item = JSON.parse(line)
      if (!Number.isFinite(item.at) || item.at < since) continue
      out.push(item)
    } catch {
      // 坏行跳过
    }
  }
  return out
}

/** 读最近 days 天的采样，按时间升序 */
export function readHistory(scope, days = 7, now = Date.now()) {
  const since = now - Math.max(1, Number(days) || 7) * 24 * 60 * 60 * 1000
  const samples = parseLines(historyPath(scope), since)
  samples.sort((a, b) => a.at - b.at)
  // 太密的时候抽稀到最多 400 个点，前端画线够用
  if (samples.length > 400) {
    const step = Math.ceil(samples.length / 400)
    return samples.filter((_, index) => index % step === 0)
  }
  return samples
}

/** 顺手清理过期采样（一天最多一次） */
export function pruneHistory(now = Date.now()) {
  for (const scope of Object.keys(FILES)) {
    try {
      const samples = parseLines(FILES[scope], now - KEEP_MS)
      fs.writeFileSync(FILES[scope], samples.map((s) => JSON.stringify(s)).join('\n') + (samples.length ? '\n' : ''))
    } catch {
      // 清理失败不影响主流程
    }
  }
}

/** 取某个时间点的心情（不晚于该时刻的最近一条） */
export function sampleAt(scope, at, days = 7, now = Date.now()) {
  const samples = readHistory(scope, days, now)
  if (!samples.length) return null
  let pick = samples[0]
  for (const sample of samples) {
    if (sample.at <= at) pick = sample
    else break
  }
  return pick
}
