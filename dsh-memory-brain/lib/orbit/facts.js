/**
 * 人物印象：把「这个人身上会变的说法」折叠成一段档案。
 * 只认主人自己说的话（原文里「我回答：」之后的段落不算依据），
 * 所以它记得的是事实，不是她自己的加工。
 *
 * 例：老王 前天去成都 / 昨天改口去重庆 / 今天说不能吃辣
 *  → 「提到 6 次；最近：去重庆（11-07）、不能吃辣（11-08）」
 */
const CUE = /(改口|改成|换成|变成|现在|以后|不要|不吃|不能|不喝|决定|打算|准备|已经|要去|想来|明天|后天|定了|算了|辞职|搬家|出差|回家|加班|生病|感冒|发了|喜欢|讨厌)/
// 噪声：调试/开发对话会被当成「关于这个人的事实」。判据是代码味，不是人名。
// 宁可漏几句，也不要把 lib/index.js:456 这种东西写进人物印象。
const NOISE = /(能动手改文件|别因此变成助手腔|你现在多数时候是在|记忆星图|记忆恒星|星图里|插件|BUILD|orbit-|\.js:\d+|lib\/|src\/|\.mjs|\.css|npm |node -e|console\.|\bfunction\b|\bconst\b|\bvar\b|git |commit|报错|堆栈|atlas-\d)/

/** 明显不是一句「关于人」的话：纯符号、图片占位、拍一拍系统行 */
const NOT_A_FACT = /^[\s\-—·:：,，。！？、\[\]()（）0-9]+$|\[图片\]|\[拍一拍\]|\[表情\]|\[语音\]|戳了戳|撤回了一条消息|已读|未读/

function sentencesOf(text) {
  return String(text || '')
    .replace(/\s+/g, ' ')
    .split(/(?<=[。！？；!?;])|\n/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 6 && s.length <= 120)
}

/** 这个人被提到/被记录的所有「事实句」，新→旧 */
export function personFacts(person, atoms) {
  const name = String(person?.title ?? '').trim()
  if (!name) return []
  const matches = atoms.filter(a => a.kind === 'person' && !a.forgotten &&
    [a.title, ...(a.aliases || [])].some(n => String(n || '').trim() === name))
  if (matches.some(a => a.id !== person.id)) return []
  const rows = []
  for (const atom of atoms) {
    if (atom.kind !== 'episode' && atom.kind !== 'diary') continue
    if (atom.forgotten || atom.editedAt) continue
    const text = String(atom.raw || atom.text || '').split(/(?:\n+[^\n]{1,40}回答：|我回答：)/)[0]
    if (!text.includes(name)) continue
    if (NOISE.test(text)) continue
    for (const s of sentencesOf(text)) {
      if (!s.includes(name) || !CUE.test(s)) continue
      if (NOT_A_FACT.test(s)) continue
      // 去掉名字之后剩下的实义内容太少（只剩「：」之类）也不算
      const bare = s.replace(name, '').replace(/^[，、,：:\s]+/, '')
      if (bare.replace(/[\s，。！？；、：:,.!?;]/g, '').length < 6) continue
      rows.push({
        at: Number(atom.createdAt || atom.at) || 0,
        text: s.replace(/^主人说：|^我回答：/, '').replace(/\s+/g, ' ').trim(),
      })
    }
  }
  rows.sort((a, b) => b.at - a.at)
  const seen = new Set()
  const out = []
  for (const row of rows) {
    const key = row.text.replace(/[\s，。！？；、]/g, '').slice(0, 12)
    if (seen.has(key)) continue
    seen.add(key)
    out.push(row)
  }
  return out
}

/** 一段话的印象（给人物卡用） */
export function buildPersonImpression(person, atoms, { max = 3, chars = 300 } = {}) {
  const facts = personFacts(person, atoms)
  if (facts.length === 0) return ''
  const stamp = (at) => {
    const d = at ? new Date(at) : null
    return d ? `${d.getMonth() + 1}-${String(d.getDate()).padStart(2, '0')}` : ''
  }
  const pieces = []
  for (const fact of facts.slice(0, max)) {
    const body = fact.text.replace(person.title, '').replace(/^[，、,\s]+/, '').slice(0, 46)
    if (!body) continue
    pieces.push(`${body}（${stamp(fact.at)}）`)
  }
  if (pieces.length === 0) return ''
  const text = `提到 ${facts.length} 次；最近：` + pieces.join('；')
  return text.slice(0, chars)
}
