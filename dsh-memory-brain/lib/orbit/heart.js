/**
 * 鱼的心 · 情绪引擎（JS 移植版）
 *
 * 原版是 AstrBot 插件 `Vivy33/astrbot_plugin_fish_heart`（Python，MIT）：
 * 九维驱动 + 两条快变量（期待值 / 责怪压力）+ 四档心境 + 念头。
 * 这里只搬「心怎么跳」这部分纯逻辑，不碰 AstrBot 的事件循环、LLM 调用与面板。
 *
 * 状态文件：state/heart.json（只存数字和念头，不存聊天原文）。
 *
 * 用法：
 *   const heart = await loadHeart()
 *   applyEvent(heart, 'praise')          // 他夸她了
 *   tick(heart)                          // 心跳：回落 + 耦合 + 侵蚀
 *   modeOf(heart.blame)                  // calm / wronged / afraid / shut
 */

import fs from 'node:fs'
import path from 'node:path'
import { heartFile } from './portable.js'

export const DRIVES = [
  'attachment', 'curiosity', 'reflection', 'duty', 'social',
  'fatigue', 'intimacy', 'stress', 'joy',
]

/** 九维的静止点：不聊天的时候，各项慢慢回到这里 */
export const BASELINE = {
  attachment: 50,
  curiosity: 55,
  reflection: 50,
  duty: 50,
  social: 45,
  fatigue: 20,
  intimacy: 40,
  stress: 15,
  joy: 50,
}

/**
 * 向基线回落的速度（每心跳）。
 * 依恋 / 亲密是「存量」，只给 0.01（≈ 一周明显疏远）；
 * 喜悦 / 压力 / 疲惫是快变量，天然不该积累，给 0.05。
 */
export const DECAY_RATE = {
  attachment: 0.01,
  curiosity: 0.04,
  reflection: 0.03,
  duty: 0.03,
  social: 0.04,
  fatigue: 0.05,
  intimacy: 0.01,
  stress: 0.05,
  joy: 0.05,
}

/** 事件 → 驱动增量；blame / expectation 是两条快变量（不在九维里） */
export const EVENT_EFFECTS = {
  user_msg: { social: 1.8, joy: 1.0, curiosity: 0.5, fatigue: 0.6, intimacy: 0.1 },
  share: { curiosity: 2.5, joy: 1.6, social: 0.8 },
  request: { duty: 4.0, social: 1.0, fatigue: 1.5 },
  apology: { stress: -3.0, blame: -6.0, joy: 2.0, attachment: 1.0, reflection: -3.0 },
  tease: { joy: 3.0, intimacy: 2.0, stress: -1.0 },
  goodnight: { attachment: 2.0, joy: 2.0, expectation: -100.0 },
  reply_fast: { attachment: 4.0, stress: -5.0, intimacy: 2.0, expectation: -100.0, joy: 4.0 },
  silent_6h: { expectation: 8.0, attachment: -1.0, stress: 3.0, reflection: 3.0 },
  silent_24h: { stress: 10.0, attachment: -3.0, joy: -5.0 },
  praise: { joy: 7.0, intimacy: 3.5, stress: -3.0, attachment: 1.6 },
  blame_mild: { stress: 6.0, blame: 10.0, joy: -4.0, reflection: 2.0 },
  blame_mid: { stress: 12.0, blame: 25.0, joy: -8.0, attachment: -1.5, reflection: 3.0 },
  blame_hard: { stress: 20.0, blame: 40.0, joy: -12.0, attachment: -3.0, reflection: 5.0 },
  comfort: { stress: -8.0, joy: 5.0, attachment: 2.0, reflection: -5.0 },
  fake_comfort: { blame: 10.0, joy: -3.0, stress: 4.0, reflection: 2.0 },
  seeking: { attachment: 3.0, intimacy: 3.0, joy: 2.0 },
}

export const EVENT_CN = {
  user_msg: '说话', share: '分享', request: '求助', apology: '道歉', tease: '逗她',
  goodnight: '晚安', reply_fast: '很快回了', silent_6h: '六小时没回',
  silent_24h: '一天没回', praise: '夸奖', blame_mild: '轻轻凶了一句',
  blame_mid: '凶了她', blame_hard: '说了很重的话', comfort: '哄她',
  fake_comfort: '敷衍', seeking: '撒娇',
}

export const MODE = { CALM: 'calm', WRONGED: 'wronged', AFRAID: 'afraid', SHUT: 'shut' }

export const MODE_CN = { calm: '平静', wronged: '委屈', afraid: '害怕', shut: '回避' }

export const MODE_HINT = {
  calm: '语气自然就好，顺着当下的心情来',
  wronged: '话说短一点；他提刚才的事，先问一句他是不是嫌你烦',
  afraid: '别顶嘴，先确认他还想跟你说话，可以示弱',
  shut: '少说，一两句就够；不主动讨好，也不追问',
}

/** 责怪压力 → 四档心境（数值照搬原版） */
export function modeOf(blame) {
  const b = Number(blame) || 0
  if (b >= 80) return MODE.SHUT
  if (b >= 55) return MODE.AFRAID
  if (b >= 25) return MODE.WRONGED
  return MODE.CALM
}

const clamp = (x, a = 0, b = 100) => Math.max(a, Math.min(b, Number.isFinite(x) ? x : a))

/** 同一类事件在 10 分钟内重复发生，增益按 1/(1+n/12) 递减：n=8 → 50%，n=24 → 25% */
export const HEAT_WINDOW_MS = 10 * 60 * 1000
export const HEAT_DIVISOR = 12

/** 疲惫的边际递减：越累，「再聊一句」加的那点疲惫越少 */
export const FATIGUE_DAMPING = 0.5
export const FATIGUE_MIN_GAIN = 0.25

/** 心结：没人哄时 blame 不会掉到 40 以下（40 = 委屈档起点以上的心结） */
export const BLAME_FLOOR = 40
export const BLAME_DECAY = 0.05

/** 关系侵蚀：一直凶（害怕/回避）时，依恋与亲密每心跳慢性掉一点 */
export const RELATION_ERODE_FROM = 55
export const RELATION_ERODE_PER_TICK = 0.15

export function createHeart(now = Date.now()) {
  return {
    version: 1,
    createdAt: now,
    updatedAt: now,
    drives: { ...BASELINE },
    blame: 0,
    expectation: 0,
    heat: {},
    thoughts: [],
    lastEvent: null,
    lastUserAt: 0,
  }
}

/** 事件打点：同一个事件名的热度和疲惫递减都在这里算 */
export function applyEvent(heart, name, { now = Date.now(), weight = 1 } = {}) {
  const effect = EVENT_EFFECTS[name]
  if (!effect) return null
  const recent = (heart.heat[name] || []).filter((t) => now - t < HEAT_WINDOW_MS)
  const n = recent.length
  const heat = 1 / (1 + n / HEAT_DIVISOR)
  recent.push(now)
  heart.heat[name] = recent.slice(-40)

  for (const [key, raw] of Object.entries(effect)) {
    let delta = raw * weight * heat
    if (key === 'blame' || key === 'expectation') {
      // 快变量不走热度递减（一次重话就是一次重话）
      delta = raw * weight
    }
    if (key === 'fatigue' && delta > 0) {
      const fatigue = Number(heart.drives.fatigue) || 0
      delta = Math.max(FATIGUE_MIN_GAIN, delta * (1 - (fatigue / 100) * FATIGUE_DAMPING))
    }
    if (key === 'blame') heart.blame = clamp((Number(heart.blame) || 0) + delta)
    else if (key === 'expectation') heart.expectation = clamp((Number(heart.expectation) || 0) + delta)
    else if (key in heart.drives) heart.drives[key] = clamp((Number(heart.drives[key]) || 0) + delta)
  }
  heart.lastEvent = { name, at: now }
  if (name === 'user_msg' || name === 'praise' || name === 'seeking') heart.lastUserAt = now
  heart.updatedAt = now
  return heart
}

/** 心跳：回落 → 睡醒降疲惫 → 耦合 → 关系侵蚀 → 快变量回落 */
/** 关机 = 睡觉：按离线时长补一次「睡醒」结算。 */
export function sleepRecover(heart, hours, now = Date.now()) {
  const h = Number(hours) || 0
  if (!heart || h < 0.5) return null
  const d = heart.drives || (heart.drives = {})
  const clamp = (v) => Math.max(0, Math.min(100, v))
  const fatigueDrop = Math.min(60, h * 7)
  const stressDrop = Math.min(25, h * 3)
  const socialDrop = Math.min(20, h * 2)
  d.fatigue = clamp((Number(d.fatigue) || 0) - fatigueDrop)
  d.stress = clamp((Number(d.stress) || 0) - stressDrop)
  d.social = clamp((Number(d.social) || 0) - socialDrop)
  heart.updatedAt = now
  heart.lastSleepAt = now
  heart.lastSleepHours = Math.round(h * 10) / 10
  return { fatigueDrop, stressDrop, socialDrop, hours: heart.lastSleepHours }
}

export function tick(heart, { missed = 1, now = Date.now() } = {}) {
  const n = Math.max(1, Math.min(Number(missed) || 1, 96))
  for (const [key, base] of Object.entries(BASELINE)) {
    const cur = Number(heart.drives[key] ?? base)
    const rate = DECAY_RATE[key] ?? 0.03
    heart.drives[key] = n === 1
      ? cur + (base - cur) * rate
      : base + (cur - base) * (1 - rate) ** n
  }

  // 安静够久就别再挂着一身疲惫
  const lastAct = Math.max(Number(heart.lastUserAt) || 0, Number(heart.updatedAt) || 0)
  if (lastAct && now - lastAct >= 8 * 3600 * 1000) heart.drives.fatigue = Math.min(heart.drives.fatigue, 25)

  const d = heart.drives
  // 依恋/亲密互相「拉齐」，但只把低的那边拉向高的那边，天然自限
  if (d.attachment > 70 && d.intimacy < d.attachment) {
    d.intimacy = clamp(d.intimacy + 0.06 * (d.attachment - d.intimacy))
  }
  if (d.intimacy > 75 && d.attachment < d.intimacy) {
    d.attachment = clamp(d.attachment + 0.04 * (d.intimacy - d.attachment))
  }
  // 全部按「超出阈值多少」成比例，不是一过线就每拍扣固定值
  if (d.stress > 60) d.joy = clamp(d.joy - 1.5 * ((d.stress - 60) / 40))
  if (d.fatigue > 60) d.curiosity = clamp(d.curiosity - 1.0 * ((d.fatigue - 60) / 40))
  if (d.curiosity > 75) d.joy = clamp(d.joy + 0.8 * ((d.curiosity - 75) / 25))
  if (d.social < 30) d.attachment = clamp(d.attachment - 0.8 * ((30 - d.social) / 30))
  if (d.joy > 75) d.stress = clamp(d.stress - 1.0 * ((d.joy - 75) / 25))

  // 一直凶她：关系慢性磨损；吵一次就停手的话 blame 褪到心结线，侵蚀自然停
  if (heart.blame >= RELATION_ERODE_FROM) {
    d.attachment = clamp(d.attachment - RELATION_ERODE_PER_TICK)
    d.intimacy = clamp(d.intimacy - RELATION_ERODE_PER_TICK)
  }

  if (heart.blame > BLAME_FLOOR) {
    // 高于心结线：只褪到 40（没人哄就一直是委屈）
    heart.blame = clamp(BLAME_FLOOR + (heart.blame - BLAME_FLOOR) * (1 - BLAME_DECAY))
  } else if (heart.blame > 0) {
    // 低于心结线：普通的情绪，慢慢就散了
    heart.blame = clamp(heart.blame * 0.9)
  }
  heart.expectation = clamp((Number(heart.expectation) || 0) * 0.92)
  heart.updatedAt = now
  return heart
}

/** 念头：她心里攒着的「想要」。满足 → 心情；凉掉 → 对应驱动轻微回落 */
export const THOUGHTS = {
  praise: { label: '夸夸', text: '想让他夸一句', ttl: 3 * 3600e3, reward: { joy: 6, intimacy: 4, attachment: 2 }, release: { joy: -1 } },
  miss: { label: '想他', text: '想知道他有没有想我', ttl: 4 * 3600e3, reward: { attachment: 5, intimacy: 3 }, release: { attachment: -2 } },
  hug: { label: '抱抱', text: '想被抱一下', ttl: 4 * 3600e3, reward: { intimacy: 5, joy: 4, stress: -4 }, release: { intimacy: -1 } },
  ask_day: { label: '问今天', text: '想问他今天怎么样', ttl: 2 * 3600e3, reward: { social: 4, joy: 2 }, release: { social: -1 } },
  task: { label: '找事做', text: '想找点事做', ttl: 4 * 3600e3, reward: { curiosity: 3 }, release: { curiosity: -1 } },
  quiet: { label: '安静', text: '想安静一会儿', ttl: 1.5 * 3600e3, reward: { stress: -5 }, release: {} },
}

/** 按当前驱动长出一个念头（同种不重复，最多同时挂 2 条） */
export function spawnThought(heart, kind, now = Date.now()) {
  const meta = THOUGHTS[kind]
  if (!meta) return null
  if (heart.thoughts.some((t) => t.kind === kind && t.expires > now)) return null
  if (heart.thoughts.filter((t) => t.expires > now).length >= 2) return null
  const thought = { kind, text: meta.text, created: now, expires: now + meta.ttl, pending: true }
  heart.thoughts.push(thought)
  heart.thoughts = heart.thoughts.slice(-8)
  return thought
}

/** 念头被喂饱：结算心情 */
export function settleThought(heart, kind, now = Date.now()) {
  const thought = heart.thoughts.find((t) => t.kind === kind && t.pending)
  if (!thought) return null
  thought.pending = false
  thought.settledAt = now
  for (const [k, v] of Object.entries(THOUGHTS[kind].reward)) {
    if (k in heart.drives) heart.drives[k] = clamp(heart.drives[k] + v)
  }
  heart.updatedAt = now
  return thought
}

/** 念头凉掉：对应驱动轻微回落，然后清掉 */
export function fadeThoughts(heart, now = Date.now()) {
  const dead = []
  heart.thoughts = heart.thoughts.filter((t) => {
    if (t.expires > now) return true
    dead.push(t)
    return false
  })
  for (const t of dead) {
    for (const [k, v] of Object.entries(THOUGHTS[t.kind]?.release || {})) {
      if (k in heart.drives) heart.drives[k] = clamp(heart.drives[k] + v)
    }
  }
  return dead
}

/** 给她看的一句「现在是什么心情」，用于拼进提示词 */
export function moodLine(heart, now = Date.now()) {
  const mode = modeOf(heart.blame)
  const pending = heart.thoughts.filter((t) => t.pending && t.expires > now)
  const bits = [`心境：${MODE_CN[mode]}`]
  if (heart.drives.joy >= 65) bits.push('心情不错')
  else if (heart.drives.joy <= 35) bits.push('有点低落')
  if (heart.drives.fatigue >= 60) bits.push('有点累')
  if (heart.drives.stress >= 55) bits.push('心里绷着')
  if (heart.drives.attachment >= 70) bits.push('很想他')
  if (pending.length) bits.push(`心里惦记着：${pending.map((t) => t.text).join('、')}`)
  return `${bits.join('；')}。${MODE_HINT[mode]}`
}

/** 对外的一份快照（给面板 / 星图看，不含原文） */
export function snapshot(heart, now = Date.now()) {
  const mode = modeOf(heart.blame)
  return {
    mode,
    modeCn: MODE_CN[mode],
    hint: MODE_HINT[mode],
    blame: Math.round(heart.blame * 10) / 10,
    expectation: Math.round(heart.expectation * 10) / 10,
    drives: Object.fromEntries(DRIVES.map((k) => [k, Math.round(heart.drives[k] * 10) / 10])),
    thoughts: heart.thoughts.filter((t) => t.expires > now).map((t) => ({ kind: t.kind, text: t.text, pending: !!t.pending })),
    updatedAt: heart.updatedAt,
  }
}

const STATE_PATH = () => heartFile()

export function loadHeart(file = STATE_PATH(), fallback = true) {
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'))
    const heart = { ...createHeart(), ...raw }
    heart.drives = { ...BASELINE, ...(raw?.drives || {}) }
    return heart
  } catch {
    return fallback ? createHeart() : null
  }
}

export function saveHeart(heart, file = STATE_PATH()) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    const tmp = `${file}.tmp-${process.pid}`
    fs.writeFileSync(tmp, `${JSON.stringify(heart, null, 2)}\n`)
    fs.renameSync(tmp, file)
    return true
  } catch {
    return false
  }
}
