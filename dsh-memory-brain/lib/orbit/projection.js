/**
 * 面向「模型读取」的唯一投影出口。
 *
 * 插件内部的工具走 model-memory.js / scope.js；桥接（qq-bridge）是另一个程序，
 * 它直读 orbit.json，以前各自抄了一份可见性规则和「原文还是摘要」的判断——两边
 * 一旦走偏，就会出现「插件挡住了、桥接漏出去」的情况。
 *
 * 所以这里只做一件事：把同一套规则再导出一次，给桥接动态 import。桥接不复制阈值、
 * 不复制简化等级，参数只有这一处。
 */
export { modelMemory } from './model-memory.js'
export {
  visibleTo,
  isChatScopedKind,
  chatKeyOfAtom,
  chatIsolationMode,
  isChatKey,
  scopeOfAtom,
  SCOPE_SELF,
  SCOPE_HER,
} from './scope.js'
export { stateOf, levelOf, zoneOf } from './engine.js'
