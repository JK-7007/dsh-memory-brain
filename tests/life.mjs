// M16.2 合成验收：只读合成原子；落库用例经 isolate 的临时 store，不接触真库。
import assert from 'node:assert/strict'
import { store, mod, home, baseline } from './isolate.mjs'

const E = await mod('orbit/engine')
const P = await mod('orbit/params')
const M = await mod('orbit/model-memory')
const projection = await mod('orbit/projection')

const DAY = P.DAY
const BASE = Date.UTC(2026, 0, 1)
const at = days => BASE + Math.round(days * DAY)
const K = 0.5
const TEXT = '合成原文：只用于验收的完整正文，不是任何真实记录。'
const GIST = '合成摘要：一段短摘要。'
const KEYWORDS = ['合成关键词甲', '合成关键词乙', '合成关键词丙']
const RESIDUAL = KEYWORDS.slice(0, P.SHADOW_WORDS).join(' · ') + ' …'
const normal = (over = {}) => ({
  id: 'life:fixture', kind: 'episode', scope: 'self', title: '合成标题',
  createdAt: BASE, lastUsedAt: BASE, lastEffectiveUseAt: BASE,
  uses: 1, spaced: 0, importance: 0.5,
  text: TEXT, gist: GIST, keywords: [...KEYWORDS],
  ...over,
})
const near = (actual, expected, tol, label) => {
  assert.ok(Number.isFinite(actual) && Math.abs(actual - expected) <= tol,
    `${label}: got ${actual}, expected ${expected} ± ${tol}`)
}

const failures = []
let passed = 0
function check(name, fn) {
  try {
    fn()
    passed += 1
    console.log('PASS ' + name)
  } catch (error) {
    failures.push({ name, error })
    console.log('FAIL ' + name + ' :: ' + String(error?.message ?? error).replace(/\s+/g, ' ').slice(0, 300))
  }
}

console.log('mode=' + (baseline ? 'baseline-015' : 'working') + ' isolated=' + (store.ROOT.startsWith(home) ? 'yes' : 'NO'))
console.log('样本观测（合成普通记忆，uses=1）：')
for (const d of [29, 30, 31, 80, 129, 130, 131]) {
  const s = E.stateOf(normal(), at(d))
  console.log(`  day=${d} retention=${s.retention} zone=${s.zone} level=${s.level}(${s.levelName}) radius=${s.radius}`)
}

check('导出：旧的纯函数接口全部保留', () => {
  for (const name of [
    'clamp', 'effectiveUses', 'useSat', 'anchorOf', 'ageDays', 'stabilityDays',
    'baseRadius', 'idleDays', 'isLifeExempt', 'isCoreKind', 'coreRadius', 'bandOf',
    'isDust', 'inArchive', 'orbitRadius', 'retention', 'zoneOf', 'levelOf',
    'simplify', 'stateOf',
  ]) assert.equal(typeof E[name], 'function', name)
  assert.equal(typeof M.modelMemory, 'function')
  assert.equal(projection.modelMemory, M.modelMemory)
})
check('导出：分区 / 可读等级 / 视觉半径 / 热度为独立纯函数', () => {
  assert.equal(typeof E.zoneOf, 'function')
  assert.equal(typeof E.readableLevelOf, 'function')
  assert.equal(typeof E.visualRadius, 'function')
  assert.equal(typeof E.heatOf, 'function')
  const a = normal()
  assert.equal(E.visualRadius(a, at(80)), E.orbitRadius(a, at(80)))
})
check('参数：30 天锚点 k 与三档保有率门槛可查', () => {
  assert.equal(P.RETENTION_K, K)
  assert.deepEqual([...P.READABLE_THRESHOLDS], [K, K / 2, 0])
})

check('曲线：第 0 天 1，第 30 天两侧同一 k，第 130 天 0', () => {
  const a = normal()
  near(E.retention(a, at(0)), 1, 1e-12, 'day0')
  near(E.retention(a, at(30)), K, 1e-12, 'day30')
  near(E.retention(a, at(130)), 0, 1e-12, 'day130')
})
check('曲线：两段均为连续线性插值，day15/80/105 符合公式', () => {
  const a = normal()
  near(E.retention(a, at(15)), (1 + K) / 2, 1e-12, 'day15')
  near(E.retention(a, at(80)), K / 2, 1e-12, 'day80')
  near(E.retention(a, at(105)), K / 4, 1e-12, 'day105')
})
check('曲线：30 天边界前后 1 ms 保有率不跳变', () => {
  const a = normal()
  const left = E.retention(a, at(30) - 1)
  const right = E.retention(a, at(30))
  assert.ok(Math.abs(right - left) <= ((1 - K) / P.SAFE_DAYS) / DAY + 1e-15,
    `day30±1ms: ${left} → ${right}`)
})
check('曲线：130 天边界前后 1 ms 保有率连续收束到 0', () => {
  const a = normal()
  const left = E.retention(a, at(130) - 1)
  const right = E.retention(a, at(130))
  assert.ok(left > 0 && Math.abs(right - left) <= (K / (P.ARCHIVE_DAYS - P.SAFE_DAYS)) / DAY + 1e-15,
    `day130±1ms: ${left} → ${right}`)
})
check('曲线：自然衰减全程单调不增，保有率限定在 [0,1]', () => {
  const a = normal()
  let previous = Infinity
  for (let i = 0; i <= 140 * 4; i += 1) {
    const value = E.retention(a, BASE + i * DAY / 4)
    assert.ok(value >= 0 && value <= 1, `range at step ${i}: ${value}`)
    assert.ok(value <= previous + 1e-12, `rebound at step ${i}: ${previous} → ${value}`)
    previous = value
  }
})
check('时钟回拨、回到原点和未来时间均确定', () => {
  const a = normal()
  near(E.ageDays(a, BASE - 10 * DAY), 0, 0, 'date before anchor')
  near(E.retention(a, BASE - 10 * DAY), 1, 0, 'rollback retention')
  assert.equal(E.zoneOf(a, BASE - 10 * DAY), 'safe')
  assert.equal(E.readableLevelOf(a, BASE - 10 * DAY), 0)
  assert.equal(E.orbitRadius(a, BASE - 10 * DAY), E.orbitRadius(a, BASE))
  near(E.retention(a, at(400)), 0, 0, 'future')
  assert.equal(E.zoneOf(a, at(400)), 'archive')
  assert.equal(E.readableLevelOf(a, at(400)), 3)
})

check('分区：<30 安全，[30,130) 消散，>=130 旧档；阈值前后 1 ms 一致', () => {
  const a = normal()
  assert.equal(E.zoneOf(a, at(30) - 1), 'safe')
  assert.equal(E.zoneOf(a, at(30)), 'dissipating')
  assert.equal(E.zoneOf(a, at(80)), 'dissipating')
  assert.equal(E.zoneOf(a, at(130) - 1), 'dissipating')
  assert.equal(E.zoneOf(a, at(130)), 'archive')
  assert.equal(E.zoneOf(a, at(131)), 'archive')
  assert.equal(E.inArchive(a, at(130) - 1), false)
  assert.equal(E.inArchive(a, at(130)), true)
})
check('可读：day29.999 原文，day30 已降为摘要', () => {
  const a = normal()
  const before = E.stateOf(a, at(30) - 1)
  assert.equal(before.zone, 'safe')
  assert.equal(before.level, 0)
  assert.equal(before.levelName, P.LEVEL_NAMES[0])
  assert.equal(before.text, TEXT)
  const edge = E.stateOf(a, at(30))
  assert.equal(edge.zone, 'dissipating')
  assert.equal(edge.level, 1)
  assert.equal(edge.levelName, P.LEVEL_NAMES[1])
  assert.equal(edge.text, GIST)
  assert.equal(E.readableLevelOf(a, at(29.5)), 0)
  assert.equal(E.readableLevelOf(a, at(45)), 1)
})
check('可读：day79.999 仍摘要，day80 已是关键词', () => {
  const a = normal()
  assert.equal(E.stateOf(a, at(80) - 1).level, 1)
  const edge = E.stateOf(a, at(80))
  assert.equal(edge.level, 2)
  assert.equal(edge.levelName, P.LEVEL_NAMES[2])
  assert.equal(edge.text, KEYWORDS.join(' · '))
  assert.equal(edge.text, E.simplify(a, 2))
  assert.equal(E.readableLevelOf(a, at(129.9)), 2)
})
check('可读：day129.999 关键词，day130 起旧档只给残影', () => {
  const a = normal()
  const last = E.stateOf(a, at(130) - 1)
  assert.equal(last.level, 2)
  assert.equal(last.text, KEYWORDS.join(' · '))
  for (const days of [130, 131, 400]) {
    const s = E.stateOf(a, at(days))
    assert.equal(s.level, 3, `day${days}`)
    assert.equal(s.levelName, P.LEVEL_NAMES[3])
    assert.equal(s.text, RESIDUAL)
    assert.equal(s.retention, 0)
  }
})
check('投影：摘要/关键词不泄原文，档案默认隐藏、显式入口仍只给残影', () => {
  const a = normal()
  const summary = M.modelMemory(a, at(30))
  assert.equal(summary.level, 1)
  assert.equal(summary.text, GIST)
  assert.equal(summary.title, '')
  const keywords = M.modelMemory(a, at(80))
  assert.equal(keywords.level, 2)
  assert.equal(keywords.text, KEYWORDS.join(' · '))
  assert.deepEqual(keywords.keywords, [])
  assert.equal(M.modelMemory(a, at(130)), null)
  const residual = M.modelMemory(a, at(130), { includeArchive: true })
  assert.equal(residual.level, 3)
  assert.equal(residual.levelName, P.LEVEL_NAMES[3])
  assert.equal(residual.text, RESIDUAL)
  assert.ok(!JSON.stringify(residual).includes(TEXT))
  assert.ok(!JSON.stringify(residual).includes(GIST))
  assert.equal(residual.raw, undefined)
  assert.equal(residual.gist, RESIDUAL)
  assert.equal(residual.title, '')
})
check('投影：五级纯文本简化兼容保留', () => {
  const a = normal()
  assert.equal(E.simplify(a, 0), TEXT)
  assert.equal(E.simplify(a, 1), GIST)
  assert.equal(E.simplify(a, 2), KEYWORDS.join(' · '))
  assert.equal(E.simplify(a, 3), RESIDUAL)
  assert.equal(E.simplify(a, 4), '')
  assert.equal(E.levelOf(P.R_SAFE), 0)
  assert.equal(E.levelOf(P.R_OUT + 1), 4)
})

check('分离：80 天时 uses 1→5、重要度提高不会提升可读等级', () => {
  const low = normal({ uses: 1, spaced: 0, importance: 0.1 })
  const high = normal({ uses: 5, spaced: 5, importance: 1, lastUsedAt: at(80) })
  const a = E.stateOf(low, at(80))
  const b = E.stateOf(high, at(80))
  assert.equal(a.level, 2)
  assert.equal(b.level, 2)
  assert.equal(a.levelName, P.LEVEL_NAMES[2])
  assert.equal(b.levelName, P.LEVEL_NAMES[2])
  assert.equal(b.text, KEYWORDS.join(' · '))
  near(a.retention, K / 2, 1e-4, 'low retention')
  near(b.retention, K / 2, 1e-4, 'high retention')
  assert.equal(a.zone, 'dissipating')
  assert.equal(b.zone, 'dissipating')
  assert.equal(M.modelMemory(high, at(80)).level, 2)
})
check('分离：视觉半径仍可被使用拉近，但不参与可读等级判定', () => {
  const low = normal({ uses: 1, spaced: 0, importance: 0.1 })
  const high = normal({ uses: 5, spaced: 5, importance: 1, lastUsedAt: at(80) })
  const rawLow = E.visualRadius(low, at(80))
  const rawHigh = E.visualRadius(high, at(80))
  assert.ok(rawHigh < rawLow, `radius high=${rawHigh}, low=${rawLow}`)
  assert.equal(E.levelOf(rawHigh), 1)
  assert.equal(E.readableLevelOf(high, at(80)), 2)
  assert.equal(E.simplify(high, E.readableLevelOf(high, at(80))), KEYWORDS.join(' · '))
})
check('视觉：普通记忆的半径随自然时间单调外移，档案外圈不回落', () => {
  const a = normal({ uses: 5, spaced: 5 })
  let previous = -Infinity
  for (let i = 0; i <= 140 * 4; i += 1) {
    const value = E.visualRadius(a, BASE + i * DAY / 4)
    assert.ok(Number.isFinite(value) && value >= previous - 1e-12, `radius rebound at step ${i}: ${previous} → ${value}`)
    previous = value
  }
  const archived1 = E.visualRadius(a, at(130))
  const archived2 = E.visualRadius(a, at(500))
  assert.equal(archived1, archived2)
  assert.ok(archived2 > P.R_OUT)
  assert.ok(E.visualRadius(a, at(130) - 1) < P.R_OUT)
})

check('豁免：核心类不随时光漂移，保留原文与核心分区', () => {
  for (const kind of ['persona', 'memory', 'diary', 'topic', 'person', 'promise']) {
    const a = normal({ id: 'life:core:' + kind, kind, uses: 99, spaced: 20, importance: 1 })
    for (const days of [0, 30, 80, 130, 1000]) {
      const s = E.stateOf(a, at(days))
      assert.equal(s.zone, 'core', kind + ' day' + days)
      assert.equal(s.retention, 1, kind + ' day' + days)
      assert.equal(s.level, 0, kind + ' day' + days)
      assert.equal(s.text, TEXT, kind + ' day' + days)
      assert.ok(s.radius <= P.R_CORE, kind + ' radius ' + s.radius)
    }
    assert.equal(E.isDust(a), false)
    assert.ok(M.modelMemory(a, at(1000)))
  }
})
check('豁免：知识全文与文档原文不套 30/80/130 天', () => {
  for (const kind of ['knowledge', 'document']) {
    const a = normal({ id: 'life:exempt:' + kind, kind })
    for (const days of [0, 30, 80, 130, 1000]) {
      const s = E.stateOf(a, at(days))
      assert.equal(s.zone, 'safe', kind + ' day' + days)
      assert.equal(s.retention, 1, kind + ' day' + days)
      assert.equal(s.level, 0, kind + ' day' + days)
      assert.equal(s.text, TEXT, kind + ' day' + days)
    }
    const first = E.visualRadius(a, at(0))
    assert.equal(E.visualRadius(a, at(1000)), first)
    assert.equal(M.modelMemory(a, at(400)).text, TEXT)
  }
})
check('手动遗忘：独立灰烬区，零保有、空文本、不进模型视图', () => {
  for (const kind of ['episode', 'knowledge']) {
    const a = normal({ id: 'life:dust:' + kind, kind, forgotten: true })
    const s = E.stateOf(a, at(5))
    assert.equal(E.isDust(a, at(5)), true)
    assert.equal(s.zone, 'dust')
    assert.equal(s.retention, 0)
    assert.equal(s.level, 4)
    assert.equal(s.levelName, P.LEVEL_NAMES[4])
    assert.equal(s.text, '')
    assert.equal(E.readableLevelOf(a, at(5)), 4)
    assert.equal(M.modelMemory(a, at(5), { includeArchive: true }), null)
    assert.equal(E.visualRadius(a, at(5)), E.visualRadius(a, at(500)))
    assert.ok(E.visualRadius(a, at(5)) > P.R_OUT)
  }
})

check('热度：纯函数有界，随有效使用次数/间隔增加，随时间冷却', () => {
  const fresh = normal({ uses: 1, spaced: 0, lastUsedAt: at(80) })
  const more = normal({ uses: 5, spaced: 0, lastUsedAt: at(80) })
  const spaced = normal({ uses: 5, spaced: 5, lastUsedAt: at(80) })
  const stale = normal({ uses: 5, spaced: 0, lastUsedAt: at(70) })
  const lower = E.heatOf(fresh, at(80))
  const higher = E.heatOf(more, at(80))
  const reinforced = E.heatOf(spaced, at(80))
  assert.ok([lower, higher, reinforced, E.heatOf(stale, at(80)), E.heatOf(more, at(1000))].every(v => Number.isFinite(v) && v >= 0 && v <= 1))
  assert.ok(lower > 0 && higher > lower, `heat: ${lower} → ${higher}`)
  assert.ok(reinforced >= higher, `spaced heat: ${higher} → ${reinforced}`)
  assert.ok(higher > E.heatOf(stale, at(80)), 'staler activity cools')
  assert.ok(E.heatOf(more, at(94)) < higher, 'future time cools')
  assert.equal(E.heatOf(more, at(79)), higher, 'clock rollback does not create negative idle time')
  assert.equal(E.heatOf(normal({ uses: 0 }), at(80)), 0)
})

let autoState
let explicitState
check('实际 store：自动触及不改锚点、分区或可读等级，只抬热度', () => {
  const id = 'life:store:auto'
  const inserted = store.insertAtom(normal({ id, uses: 1 }))
  assert.ok(inserted, 'synthetic insert')
  store.saveNow()
  const before = E.stateOf(store.getAtom(id), at(80))
  const auto = store.touchAtom(id, 'recall', { explicit: false, now: at(80) })
  assert.ok(auto)
  assert.equal(auto.lastEffectiveUseAt, BASE)
  assert.equal(auto.uses, 2)
  assert.equal(auto.spaced, 1)
  assert.equal(auto.usage.at(-1).effective, false)
  autoState = E.stateOf(auto, at(80))
  assert.equal(autoState.zone, 'dissipating')
  assert.equal(autoState.level, 2)
  assert.equal(autoState.levelName, P.LEVEL_NAMES[2])
  assert.equal(autoState.anchorAt, BASE)
  assert.equal(autoState.text, KEYWORDS.join(' · '))
  near(autoState.retention, before.retention, 1e-4, 'retention after auto')
  assert.ok(E.heatOf(auto, at(80)) > E.heatOf(store.getAtom(id), at(80)) - 1e-12)
  const baselineHeat = 1 - Math.exp(-1 / P.USE_SAT_K)
  assert.ok(E.heatOf(auto, at(80)) > baselineHeat * 0.5, 'a fresh automatic touch raises heat')
  const next = store.touchAtom(id, 'mention', { now: at(81) })
  assert.equal(next.lastEffectiveUseAt, BASE)
  assert.equal(E.stateOf(next, at(81)).zone, 'dissipating')
  assert.equal(E.stateOf(next, at(81)).level, 2)
  assert.equal(M.modelMemory(next, at(81)).level, 2)
})
check('实际 store：显式复习可复位寿命，随后自动触及不能再次续期', () => {
  const id = 'life:store:auto'
  const reviewed = store.touchAtom(id, 'recall', { explicit: true, now: at(140) })
  assert.equal(reviewed.lastEffectiveUseAt, at(140))
  assert.equal(reviewed.usage.at(-1).effective, true)
  explicitState = E.stateOf(reviewed, at(140))
  assert.equal(explicitState.anchorAt, at(140))
  assert.equal(explicitState.zone, 'safe')
  assert.equal(explicitState.level, 0)
  assert.equal(explicitState.retention, 1)
  assert.equal(explicitState.text, TEXT)
  assert.equal(M.modelMemory(reviewed, at(140)).text, TEXT)
  const auto = store.touchAtom(id, 'recall', { explicit: false, now: at(170) })
  assert.equal(auto.lastEffectiveUseAt, at(140))
  const s = E.stateOf(auto, at(170))
  assert.equal(s.zone, 'dissipating')
  assert.equal(s.level, 1)
  assert.equal(s.text, GIST)
  near(s.retention, K, 1e-4, '30 days after explicit review')
  const rewound = store.touchAtom(id, 'recall', { explicit: true, now: at(130) })
  assert.equal(rewound.lastEffectiveUseAt, at(140), 'explicit clock rollback must not rewind anchor')
  assert.equal(E.stateOf(rewound, at(140)).retention, 1)
  store.saveNow()
})
check('实际 store：普通触及不能唤醒灰烬或改写它；显式复习保留唤醒', () => {
  const dustId = 'life:store:dust'
  const original = store.insertAtom(normal({ id: dustId, forgotten: true }))
  assert.ok(original, 'synthetic dust insert')
  const snapshot = structuredClone(original)
  assert.equal(store.touchAtom(dustId, 'recall', { explicit: false, now: at(5) }), null)
  assert.deepEqual(store.getAtom(dustId), snapshot)
  const revived = store.touchAtom(dustId, 'recall', { explicit: true, now: at(140) })
  assert.ok(revived && revived.forgotten === false)
  assert.equal(revived.lastEffectiveUseAt, at(140))
  const s = E.stateOf(revived, at(140))
  assert.equal(s.zone, 'safe')
  assert.equal(s.level, 0)
  assert.equal(s.text, TEXT)
  store.saveNow()
})

check('纯函数不修改输入，关键状态可重复求值', () => {
  const a = normal()
  const snapshot = JSON.stringify(a)
  for (const days of [-10, 0, 10, 30, 80, 130, 500]) {
    const now = at(days)
    E.anchorOf(a)
    E.ageDays(a, now)
    E.zoneOf(a, now)
    E.retention(a, now)
    E.readableLevelOf(a, now)
    E.visualRadius(a, now)
    E.heatOf(a, now)
    E.stateOf(a, now)
    M.modelMemory(a, now, { includeArchive: true })
  }
  assert.equal(JSON.stringify(a), snapshot)
})

console.log(`SUMMARY mode=${baseline ? 'baseline' : 'working'} passed=${passed} failed=${failures.length}`)
if (baseline) {
  assert.ok(failures.length > 0, '基线应当复现 M16.2 缺陷')
  process.exitCode = 1
} else {
  assert.equal(failures.length, 0, 'M16.2 验收存在失败项')
}
