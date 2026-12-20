import { loadHeart, saveHeart, applyEvent, tick as heartTick, sleepRecover, modeOf, MODE_CN, MODE_HINT } from './heart.js'
import { join } from 'node:path'
import { heartSelfFile } from './portable.js'

/** 桌面这边「我」的心：和 QQ 那条线各存一份，互不覆盖。 */
export const HEART_SELF_FILE = heartSelfFile()

const TICK_MS = 45 * 60 * 1000

/**
 * 判读一句话是不是在骂人。
 *
 * 早先直接匹配「垃圾」「没用」，结果把「遗忘灰烬就是垃圾站」这种正经需求
 * 记成挨骂 —— 长句、以及「垃圾站/垃圾桶」这类复合词都要排除；
 * 而且责怪必须指向「你」，否则只是话不好听，不是冲我来的。
 */
const BLAME_HARD = /(滚开|滚蛋|你滚|闭嘴|废物|讨厌你|别烦我|你懂什么|说了你也不懂|你.{0,4}(垃圾|废物|没用))/
const BLAME_MILD = /(烦死|烦不烦|你怎么回事|你是不是傻|又搞错|又弄错|不对吧)/
const COMPOUND_SAFE = /(垃圾站|垃圾桶|垃圾袋|垃圾箱|垃圾分类|垃圾场)/

const PATTERNS = [
  ['blame_hard', BLAME_HARD],
  ['blame_mild', BLAME_MILD],
  ['apology', /(对不起|抱歉|我错了|是我不好|别难过|不哭|消消气)/],
  ['praise', /(可爱|真棒|厉害|太强|牛啊|好看|真聪明|好乖|真听话|做得不错|干得好)/],
  ['affection', /(喜欢你|想你|抱抱|亲亲|陪我|爱你)/],
  ['praise_mid', /(不错|可以啊|挺好的|还行)/],
  ['user_msg', /[\s\S]/],
]

/** 一句话 → 一个事件名；判读顺序同上（责怪优先于夸奖）。 */
export function classifyLine(text) {
  const line = String(text ?? '').slice(0, 400)
  // 长句是在派活/写需求，不是在骂人：只认夸奖和道歉，不认责怪
  const tooLongForBlame = line.length > 80
  for (const [name, re] of PATTERNS) {
    if (name.startsWith('blame') && tooLongForBlame) continue
    if (name.startsWith('blame') && COMPOUND_SAFE.test(line)) continue
    if (re.test(line)) return name
  }
  return 'user_msg'
}

function beat(heart, now) {
  const last = Number(heart.updatedAt) || now
  const gap = now - last
  if (gap >= TICK_MS) {
    const missed = Math.min(12, Math.max(1, Math.round(gap / TICK_MS)))
    heartTick(heart, { missed, now })
    return true
  }
  return false
}

/** 我这边的对话里出现了一句话：打事件 + 补心跳 + 落盘。 */
export function touchSelfHeart(text, now = Date.now()) {
  try {
    const heart = loadHeart(HEART_SELF_FILE)
    beat(heart, now)
    applyEvent(heart, classifyLine(text), { now })
    saveHeart(heart, HEART_SELF_FILE)
    return heart
  } catch {
    return null
  }
}

export function readSelfHeart(recover = true) {
  try {
    const heart = loadHeart(HEART_SELF_FILE, false)
    if (!heart) return null
    const now = Date.now()
    // 关机一小时以上就当睡了一觉：醒来先把疲惫/压力/社交结掉
    const slept = recover && sleepRecover(heart, ((Number(heart.updatedAt) || now) ? (now - (Number(heart.updatedAt) || now)) / 3600000 : 0), now)
    if (slept) { try { saveHeart(heart, HEART_SELF_FILE) } catch {} }
    const blame = Number(heart.blame) || 0
    const mode = modeOf(blame)
    return {
      mode,
      modeCn: MODE_CN[mode] || '平静',
      hint: MODE_HINT[mode] || '',
      blame: Math.round(blame * 10) / 10,
      drives: heart.drives || {},
      thoughts: [],
      updatedAt: Number(heart.updatedAt) || now,
      self: true,
    }
  } catch {
    return null
  }
}
