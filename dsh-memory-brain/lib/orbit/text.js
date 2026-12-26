/** 文本处理：从一段原始文本里抽出标题、摘要、关键词。不依赖分词库。 */

const STOP = new Set([
  '的', '了', '是', '在', '我', '你', '他', '她', '它', '们', '这', '那', '个', '和', '就', '也', '都', '而',
  '与', '及', '或', '但', '不', '有', '没', '要', '会', '能', '可', '把', '被', '让', '给', '对', '从', '到',
  '一', '上', '下', '里', '中', '后', '前', '时', '很', '还', '又', '再', '才', '就', '吗', '呢', '吧', '啊',
  '什么', '这个', '那个', '什么', '怎么', '因为', '所以', '如果', '可以', '已经', '一个', '我们', '他们',
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'are', 'was', 'but', 'not', 'you', 'have', 'has',
])

/** 去掉 Markdown 标记、代码块、多余空白 */
export function cleanText(input, limit = 4000) {
  let text = String(input ?? '')
  text = text.replace(/```[\s\S]*?```/g, ' [代码] ')
  text = text.replace(/`([^`]{0,200})`/g, '$1')
  text = text.replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
  text = text.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
  text = text.replace(/^#{1,6}\s*/gm, '')
  text = text.replace(/^\s*[-*+]\s+/gm, '')
  // '>' is Markdown only as a line prefix. Removing it in the middle of a
  // threshold silently changes the assertion and breaks exact source checking.
  text = text.replace(/^[ \t]{0,3}>+[ \t]+/gm, '').replace(/[*_~|]+/g, ' ')
  text = text.replace(/[ \t]+/g, ' ')
  text = text.replace(/\n{3,}/g, '\n\n')
  return text.trim().slice(0, limit)
}

/** 摘要：第一段有内容的话，压到 n 字 */
export function gistOf(input, n = 140) {
  const text = cleanText(input, 2000).replace(/\n+/g, ' ')
  if (!text) return ''
  const cut = text.slice(0, n)
  return cut.length < text.length ? cut + '…' : cut
}

/** 标题：用户消息的首句前 n 字 */
export function titleOf(input, n = 60) {
  const text = cleanText(input, 400).replace(/\n+/g, ' ').trim()
  if (!text) return ''
  const firstSentence = text.split(/(?<=[。！？!?；;])/)[0] ?? text
  const cut = (firstSentence || text).trim().slice(0, n)
  return cut.length < text.length && cut.length >= n ? cut + '…' : cut
}

const CJK = /[\u4e00-\u9fff]/

/**
 * 关键词：中文字二元组 + 英文单词（长度 ≥3），按频率排序，取前 limit 个。
 * 不追求分词准确，只要能让一颗快消散的星球还剩几个能认出它的词。
 */
export function keywordsOf(input, limit = 8) {
  const text = cleanText(input, 6000).toLowerCase()
  const counts = new Map()

  // 英文 / 数字词
  for (const word of text.match(/[a-z][a-z0-9_+.#-]{2,}/g) ?? []) {
    if (STOP.has(word)) continue
    counts.set(word, (counts.get(word) ?? 0) + 1)
  }

  // 中文二元组
  const runs = text.match(/[\u4e00-\u9fff]+/g) ?? []
  for (const run of runs) {
    for (let i = 0; i + 2 <= run.length; i += 1) {
      const gram = run.slice(i, i + 2)
      if (STOP.has(gram)) continue
      counts.set(gram, (counts.get(gram) ?? 0) + 1)
    }
  }

  const scored = [...counts.entries()]
    .filter(([word, count]) => count > 1 || (CJK.test(word) && count === 1))
    .sort((a, b) => b[1] - a[1] || b[0].length - a[0].length)

  const picked = []
  for (const [word] of scored) {
    // 去掉被更长关键词完全包含的碎片
    if (picked.some((kept) => kept.includes(word))) continue
    picked.push(word)
    if (picked.length >= limit) break
  }
  return picked
}
