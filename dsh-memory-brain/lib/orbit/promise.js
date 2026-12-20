import { listAtoms, upsertAtom, getAtom, saveNow, STORE_PATH } from './store.js'
import { visibleTo } from './scope.js'

/**
 * 约定：她答应过谁什么、什么时候兑现。
 *
 * 和普通记忆不一样——约定不该被忘掉，所以它在引擎里属于「核心类」，
 * 永远贴着恒星；兑现了就打个勾，过期的标红。
 */

export const PROMISE_KIND = 'promise'

export const STATUS = ['pending', 'done', 'missed', 'cancelled']

const STATUS_CN = { pending: '等着', done: '兑现了', missed: '没做到', cancelled: '取消了' }

export function statusCn(status) {
  return STATUS_CN[status] || status
}

/** 到期了还没做的，标记成 missed（只在读取时顺手算，不改历史） */
export function effectiveStatus(atom, now = Date.now()) {
  const status = atom?.status || 'pending'
  if (status !== 'pending') return status
  const due = Number(atom?.dueAt) || 0
  if (due && due < now) return 'missed'
  return 'pending'
}

export function promiseView(atom, now = Date.now()) {
  const dueAt = Number(atom?.dueAt) || 0
  const daysLeft = dueAt ? Math.round((dueAt - now) / (24 * 60 * 60 * 1000) * 10) / 10 : null
  return {
    id: atom.id,
    scope: atom.scope,
    what: atom.what || atom.title,
    to: atom.to || '',
    dueAt,
    daysLeft,
    status: effectiveStatus(atom, now),
    statusCn: statusCn(effectiveStatus(atom, now)),
    createdAt: atom.createdAt,
    resolvedAt: atom.resolvedAt || 0,
    note: atom.note || '',
  }
}

export function listPromises(now = Date.now(), viewer = {scope:'self',chatKey:''}) {
  return listAtoms()
    .filter((atom) => atom.kind === PROMISE_KIND && visibleTo(atom, viewer))
    .map((atom) => promiseView(atom, now))
    .sort((a, b) => {
      const rank = { pending: 0, missed: 1, done: 2, cancelled: 3 }
      const diff = (rank[a.status] ?? 9) - (rank[b.status] ?? 9)
      if (diff !== 0) return diff
      return (a.dueAt || Number.MAX_SAFE_INTEGER) - (b.dueAt || Number.MAX_SAFE_INTEGER)
    })
}

/** 新建/更新一条约定。dueAt 可以是 ISO 字符串或毫秒数 */
export function putPromise({ id, what, to = '', dueAt = 0, scope = 'self', note = '', status = 'pending' }) {
  const text = String(what || '').trim()
  if (!text) throw new Error('约定内容不能为空')
  const due = typeof dueAt === 'string' ? Date.parse(dueAt) || 0 : Number(dueAt) || 0
  const atomId = id || `promise:${Date.now().toString(36)}:${Math.random().toString(36).slice(2, 6)}`
  const existing = getAtom(atomId)
  const now = Date.now()
  const atom = {
    ...(existing || {}),
    id: atomId,
    kind: PROMISE_KIND,
    scope,
    title: text.slice(0, 80),
    what: text,
    to: String(to || '').slice(0, 40),
    dueAt: due,
    note: String(note || '').slice(0, 400),
    status,
    dueText: due ? new Date(due).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }) : '',
    createdAt: existing?.createdAt || now,
    lastUsedAt: now,
    uses: (existing?.uses || 0) + 1,
    importance: 0.9,
  }
  upsertAtom(atom)
  saveNow()
  return promiseView(atom, now)
}

export function resolvePromise(id, status = 'done', now = Date.now()) {
  const atom = getAtom(id)
  if (!atom) throw new Error('没找到这条约定')
  atom.status = STATUS.includes(status) ? status : 'done'
  atom.resolvedAt = now
  atom.lastUsedAt = now
  upsertAtom(atom)
  saveNow()
  return promiseView(atom, now)
}

export function removePromise(id) {
  const atom = getAtom(id)
  if (!atom) return false
  atom.status = 'cancelled'
  atom.resolvedAt = Date.now()
  upsertAtom(atom)
  saveNow()
  return true
}

export const PROMISE_STORE_HINT = STORE_PATH
