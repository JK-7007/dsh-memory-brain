// Isolated view: no default transport, route, storage, or host imports.
const SPEAKERS = { owner: '本人', dad: '桌面助手', fish: '桥接助手', other: '其他', unknown: '未知' }
const TOPICS = { life: '生活', project: '项目', decision: '决定', todo: '待办', unclassified: '未分类' }
const ERRORS = {
  stale: '档案已更新，请从第一页重新读取。', 'not-found': '这条对话已不可读取。',
  denied: '当前没有此档案的读取权限。', unauthenticated: '尚未通过桌面身份验证。',
  invalid: '读取参数无效。', unavailable: '暂时无法读取档案。',
}
const label = (names, value, fallback) => Object.hasOwn(names, value) ? names[value] : fallback
const validPage = (page, mode, source, id, offset) => {
  if (typeof page.version !== 'string' || !page.version ||
    !(page.nextOffset === null || (Number.isSafeInteger(page.nextOffset) && page.nextOffset > offset))) return false
  const validRow = item => item?.source === source && typeof item.id === 'string' && item.id.length > 0
  if (mode === 'read') return validRow(page.item) && page.item.id === id &&
    (typeof page.item.text === 'string' || (page.item.text === null && page.nextOffset === null))
  return Number.isSafeInteger(page.total) && page.total >= 0 && Array.isArray(page.items) &&
    page.items.every(item => validRow(item) && (mode === 'events'
      ? Array.isArray(item.refs) && item.refs.every(ref => typeof ref === 'string' && ref.length > 0)
      : item.excerpt === null || typeof item.excerpt === 'string'))
}

export function createArchiveHistory({ createElement: h, useState, useEffect, useRef }) {
  const button = (text, onClick, attrs = {}) => h('button', { type: 'button', className: 'ms-btn', onClick, ...attrs }, text)
  const blank = (mode, extra) => ({ options: { mode, limit: 30, offset: 0, ...extra }, trail: [] })
  const metadata = item => {
    const source = label({ 'host-user': '宿主记录', 'host-agent': '宿主记录', 'qq-owner-ingress': 'QQ 来信',
      'qq-other-ingress': 'QQ 来信', 'qq-send-accepted': '发送接口已受理 · 未读回',
      'qq-send-readback': 'QQ 消息已读回' }, item.evidence, '证据未验证')
    return `${item.day || '日期未知'} · ${label(SPEAKERS, item.speaker, '未知')} · ${source}`
  }

  function View({ source, request }) {
    const [list, setList] = useState(() => blank('dialogue'))
    const [detail, setDetail] = useState(null)
    const [query, setQuery] = useState('')
    const [day, setDay] = useState('')
    const [speaker, setSpeaker] = useState('')
    const [response, setResponse] = useState(null)
    const heading = useRef(null)
    const tab = useRef(null)
    const restoreFocus = useRef(false)
    const view = detail || list
    const { mode, id, offset } = view.options
    const reading = mode === 'read'
    const current = response?.view === view && response.request === request ? response.page : null

    useEffect(() => {
      const controller = new AbortController()
      Promise.resolve().then(() => controller.signal.aborted ? null : request({ source, ...view.options }, { signal: controller.signal }))
        .then(page => {
          if (controller.signal.aborted) return
          if (!page || typeof page.status !== 'string' || (page.status === 'ok' &&
            (!validPage(page, mode, source, id, offset) || (view.options.version !== undefined && view.options.version !== page.version)))) {
            page = { status: 'unavailable' }
          }
          setResponse({ view, request, page })
        })
        .catch(() => {
          if (!controller.signal.aborted) setResponse({ view, request, page: { status: 'unavailable' } })
        })
      return () => controller.abort()
    }, [source, request, view])

    useEffect(() => {
      if (reading) heading.current?.focus({ preventScroll: true })
      else if (restoreFocus.current) {
        tab.current?.focus({ preventScroll: true })
        restoreFocus.current = false
      }
    }, [reading, id])

    const move = reading ? setDetail : setList
    const changePage = (target, trail) => move({ options: { ...view.options, offset: target, version: current.version }, trail })
    const first = () => {
      const { version, ...options } = view.options
      move({ options: { ...options, offset: 0 }, trail: [] })
    }
    const open = ref => setDetail(blank('read', { id: ref }))
    const back = () => {
      restoreFocus.current = true
      // Re-read the list from page one; never reuse an old snapshot's rows or token.
      const { version, ...options } = list.options
      setList({ options: { ...options, offset: 0 }, trail: [] })
      setDetail(null)
    }
    const search = event => {
      event.preventDefault()
      setList(blank(mode, { ...(query.trim() ? { query: query.trim() } : {}), ...(day ? { day } : {}), ...(speaker ? { speaker } : {}) }))
    }
    const pagination = current?.status === 'ok' && (view.trail.length || current.nextOffset !== null) ?
      h('nav', { className: 'ms-kb-doc-head', 'aria-label': reading ? '对话正文分页' : '档案列表分页' },
        button('上一页', () => changePage(view.trail.at(-1), view.trail.slice(0, -1)), { disabled: !view.trail.length }),
        button('下一页', () => changePage(current.nextOffset, [...view.trail, offset]), { disabled: current.nextOffset === null })) : null

    return h('section', { className: 'ms-kb-list', 'aria-label': '历史档案' },
      h('div', { className: 'ms-kb-sum' }, h('strong', null, '历史档案'), h('span', null, '仅桌面可见 · 只读')),
      !reading ? h('nav', { className: 'ms-kb-meta', 'aria-label': '历史档案视图' },
        ...[['dialogue', '历史对话'], ['events', '事件候选']].map(([key, title]) => button(title,
          () => { if (mode !== key) { setList(blank(key)); setQuery(''); setDay(''); setSpeaker('') } },
          { key, ref: mode === key ? tab : null, 'aria-pressed': mode === key }))) :
        h('div', { className: 'ms-kb-doc-head' }, h('h3', { ref: heading, tabIndex: -1 }, '对话正文'),
          button(list.options.mode === 'events' ? '返回事件候选' : '返回历史对话', back)),
      !reading ? h('form', { className: 'ms-kb-form', onSubmit: search },
        h('label', null, '关键词', h('input', { type: 'search', maxLength: 160, value: query, onChange: e => setQuery(e.target.value) })),
        h('label', null, '日期（北京时间）', h('input', { type: 'date', value: day, onChange: e => setDay(e.target.value) })),
        h('label', null, '说话人', h('select', { value: speaker, onChange: e => setSpeaker(e.target.value) },
          h('option', { value: '' }, '全部'), ...Object.entries(SPEAKERS).map(([key, name]) => h('option', { key, value: key }, name)))),
        h('button', { type: 'submit', className: 'ms-btn' }, mode === 'events' ? '筛选事件候选' : '搜索对话')) : null,
      mode === 'events' ? h('p', { className: 'ms-kb-footnote' }, '分类是候选，不代表事件已确认。可打开引用查看原始对话。') : null,
      h('div', { 'aria-busy': !current },
        !current ? h('p', { className: 'ms-kb-note', role: 'status' }, '正在读取档案…') :
          current.status !== 'ok' ? h('div', null,
            h('p', { className: 'ms-kb-note', role: 'alert' }, label(ERRORS, current.status, ERRORS.unavailable)),
            current.status === 'stale' ? button('从第一页重新读取', first) :
              current.status === 'unavailable' ? button('重试', () => move({ ...view })) : null) :
            reading ? h('article', { className: 'ms-kb-doc' },
              h('p', { className: 'ms-kb-doc-meta' }, metadata(current.item)),
              h('p', { className: 'ms-kb-doc-meta', role: 'status' }, `第 ${view.trail.length + 1} 页`),
              h('div', { className: 'ms-kb-doc-body', key: offset }, current.item.text === null ? '正文不可用。' : current.item.text || '这条对话没有文字。')) :
              h('div', null,
                h('p', { className: 'ms-kb-note', role: 'status' }, current.items.length ? `第 ${offset + 1}–${offset + current.items.length} 条 / 共 ${current.total} 条` :
                  mode === 'events' ? '没有事件候选。' : '没有匹配的对话。'),
                ...current.items.map(item => h('article', { className: 'ms-kb-doc', key: item.id },
                  mode === 'events' ? h('div', null,
                    h('strong', null, label(TOPICS, item.topic, '未分类') + ' · 候选'),
                    h('div', { className: 'ms-kb-meta' }, ...item.refs.map((ref, i) => button(`查看引用 ${i + 1}`, () => open(ref), { key: ref })))) :
                    h('div', null, h('p', { className: 'ms-kb-doc-meta' }, metadata(item)),
                      h('p', { className: 'ms-kb-footnote' }, item.excerpt === null ? '正文不可用。' : item.excerpt),
                      button('查看正文', () => open(item.id)))))),
        pagination))
  }
  // Changing source must discard prior rows, pagination versions and in-flight work.
  return function ArchiveHistory({ source, request }) {
    return typeof source === 'string' && source && typeof request === 'function' ? h(View, { key: source, source, request }) : null
  }
}
