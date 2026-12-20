/**
 * 人物解析与身份边界（M16.1）。
 *
 * 唯一解析器 resolvePerson：
 *   可信 viewer → 稳定 personId → 显式身份绑定(identity handle) → 唯一精确名称/别名匹配 → 新人物
 * - 主人别名只来自显式配置 configurePeople({ owners, bindings })；未配置时不改任何名字、不加任何别名。
 * - 主人别名只解析到该域配置的那张人物卡；该域未配置主人时一律隔离，不落到别的卡。
 * - 同名多义返回 candidates 且不写入；零匹配走新建；绝不回退到「池里只剩一个人」。
 * - 新人物 ID 只含不可逆摘要，不含姓名、QQ 号、chatKey；旧 ID 原样保留。
 * - 新原子显式携带 viewer 的 scope/chatKey/session 归属；旧记录不迁移、不删除，旧别名只增不减。
 */
import { createHash } from 'node:crypto'
import { getAtom, isRemoved, listAtoms, listRelations, insertAtom, upsertRelation, updateAtom, touchAtom } from './store.js'
import { isChatKey, visibleTo } from './scope.js'
import { modelMemory } from './model-memory.js'

const clampName = (value) => String(value ?? '').trim().slice(0, 40)
const foldName = (value) => clampName(value).toLowerCase()
const MAX_ALIASES = 64

let activeConfig = Object.freeze({ owners: Object.freeze([]), bindings: Object.freeze([]) })

function normalizeOwner(entry) {
  if (!entry || typeof entry !== 'object') return null
  const id = typeof entry.id === 'string' ? entry.id.trim() : ''
  const name = clampName(entry.name)
  if (!id || !name) return null
  const scope = entry.scope === 'her' ? 'her' : 'self'
  const chatKey = scope === 'her' ? String(entry.chatKey ?? '') : ''
  if (scope === 'her' && !isChatKey(chatKey)) return null
  const aliases = [...new Set((Array.isArray(entry.aliases) ? entry.aliases : []).map(clampName).filter(Boolean))]
  return Object.freeze({ id, name, aliases: Object.freeze(aliases.length ? aliases : [name]), scope, chatKey })
}

function domainKeyOf(viewer) {
  if (viewer?.scope === 'her') return isChatKey(viewer.chatKey) ? 'her|' + viewer.chatKey : null
  if (viewer?.scope === 'self') return 'self'
  return null
}

/**
 * 显式人物配置：{ owners?: [{ id, name, aliases?, scope?: 'self'|'her', chatKey? }], owner?: {...}, bindings?: [{ handle, id }] }。
 * owner 是单个 owner 条目的别名写法。每次调用整体替换上一份配置；默认没有任何主人名或绑定。
 * 配置只在内存中生效，不写入记忆库、不改历史人物。
 */
export function configurePeople(input) {
  const src = input && typeof input === 'object' && !Array.isArray(input) ? input : {}
  const owners = []
  const seen = new Set()
  for (const entry of [...(src.owner ? [src.owner] : []), ...(Array.isArray(src.owners) ? src.owners : [])]) {
    const owner = normalizeOwner(entry)
    if (!owner) continue
    const key = domainKeyOf(owner) + '|' + owner.id
    if (seen.has(key)) continue
    seen.add(key)
    owners.push(owner)
  }
  const bindings = []
  const handles = new Set()
  for (const item of Array.isArray(src.bindings) ? src.bindings : []) {
    const handle = foldName(item?.handle)
    const id = typeof item?.id === 'string' ? item.id.trim() : ''
    if (!handle || !id || handles.has(handle)) continue
    handles.add(handle)
    bindings.push(Object.freeze({ handle, id }))
  }
  activeConfig = Object.freeze({ owners: Object.freeze(owners), bindings: Object.freeze(bindings) })
  return activeConfig
}

export function getPeopleConfig() {
  return activeConfig
}

/** 可信 viewer：桌面 self 无 chatKey；her 必须带合法 chatKey；不接受 relaxed / ownerView。 */
export function usableViewer(viewer) {
  if (!viewer || typeof viewer !== 'object' || viewer.relaxed || viewer.ownerView) return false
  if (viewer.scope === 'self') return !viewer.chatKey
  return viewer.scope === 'her' && isChatKey(viewer.chatKey)
}

/** 该称呼是否被配置保留为主人专属称呼（任意域）。 */
export function isReservedOwnerAlias(rawName, config = activeConfig) {
  const key = foldName(rawName)
  return Boolean(key) && (config?.owners || []).some((owner) => owner.aliases.some((alias) => foldName(alias) === key))
}

function ownerForAlias(rawName, viewer, config) {
  const key = foldName(rawName)
  const domain = domainKeyOf(viewer)
  if (!key || !domain) return null
  return (config?.owners || []).find((owner) => domainKeyOf(owner) === domain
    && owner.aliases.some((alias) => foldName(alias) === key)) || null
}

function ownersInDomain(viewer, config = activeConfig) {
  const domain = domainKeyOf(viewer)
  return (config?.owners || []).filter((owner) => domainKeyOf(owner) === domain)
}

/**
 * 仅做称呼归一：显式配置且属于当前域的主人别名归到该域主人规范名；其余原样返回。
 * her 未提供 chatKey 时无法确定域，不做归一。
 */
export function canonicalPersonName(name, scope, chatKey = '', config = activeConfig) {
  const raw = clampName(name)
  if (!raw) return ''
  const viewer = scope === 'her' ? { scope: 'her', chatKey } : { scope: 'self', chatKey: '' }
  const owner = ownerForAlias(raw, viewer, config)
  return owner ? owner.name : raw
}

/** 稳定人物 ID：仅域标识 + 规范称呼的不可逆摘要，不含姓名、QQ 号或 chatKey 明文。 */
export function newPersonId(viewer, name) {
  const domain = domainKeyOf(viewer)
  const folded = foldName(name)
  if (!domain || !folded) return ''
  const digest = createHash('sha256').update(domain + '\u0000' + folded).digest('hex').slice(0, 24)
  return 'person:p:' + digest
}

function visiblePerson(id, viewer) {
  const atom = getAtom(id)
  return atom && atom.kind === 'person' && !atom.forgotten && visibleTo(atom, viewer) ? atom : null
}

function nameKeysOf(atom) {
  const keys = new Set()
  const add = (value) => { const key = foldName(value); if (key) keys.add(key) }
  add(atom.title)
  if (Array.isArray(atom.aliases)) for (const alias of atom.aliases) add(alias)
  return keys
}

/** 当前 viewer 可见、名称精确匹配的候选；主人专属称呼只可能命中该域配置的主人卡。 */
export function matchingPersons(rawName, viewer, config = activeConfig) {
  if (!usableViewer(viewer)) return []
  const key = foldName(rawName)
  if (!key) return []
  const candidates = listAtoms().filter((atom) => atom && atom.kind === 'person'
    && !atom.forgotten && visibleTo(atom, viewer) && nameKeysOf(atom).has(key))
  if (isReservedOwnerAlias(rawName, config)) {
    const owner = ownerForAlias(rawName, viewer, config)
    return owner ? candidates.filter((atom) => atom.id === owner.id) : []
  }
  return candidates
}

/**
 * 唯一解析器。返回：
 *   { status:'resolved', atom, via:'id'|'identity'|'owner'|'name', name }
 *   { status:'new', id, name, owner? }
 *   { status:'ambiguous', name, candidates:[{id,title}] }
 *   { status:'unavailable', reason }
 *   { status:'invalid-name' }
 */
export function resolvePerson({ name, id, identity, viewer, config = activeConfig } = {}) {
  if (!usableViewer(viewer)) return { status: 'unavailable', reason: 'viewer' }
  const explicitId = typeof id === 'string' ? id.trim() : ''
  if (explicitId) {
    const atom = visiblePerson(explicitId, viewer)
    return atom
      ? { status: 'resolved', atom, via: 'id', name: String(atom.title || clampName(name)) }
      : { status: 'unavailable', reason: 'missing-id' }
  }
  const handle = foldName(identity)
  if (handle) {
    const binding = (config?.bindings || []).find((item) => item.handle === handle)
    if (binding) {
      // 显式绑定命中后只看绑定目标：不可见就隔离，绝不回落到按名字匹配或新建。
      const atom = visiblePerson(binding.id, viewer)
      return atom
        ? { status: 'resolved', atom, via: 'identity', name: String(atom.title || clampName(name)) }
        : { status: 'unavailable', reason: 'binding' }
    }
  }
  const rawName = clampName(name)
  if (!rawName) return { status: 'invalid-name' }
  if (isReservedOwnerAlias(rawName, config)) {
    const owner = ownerForAlias(rawName, viewer, config)
    if (!owner) return { status: 'unavailable', reason: 'owner-alias', name: rawName }
    const stored = getAtom(owner.id)
    if (stored) {
      if (stored.kind === 'person' && !stored.forgotten && visibleTo(stored, viewer)) {
        return { status: 'resolved', atom: stored, via: 'owner', name: String(stored.title || owner.name) }
      }
      return { status: 'unavailable', reason: 'owner', name: owner.name }
    }
    if (isRemoved(owner.id)) return { status: 'unavailable', reason: 'owner', name: owner.name }
    return { status: 'new', id: owner.id, name: owner.name, owner }
  }
  const candidates = matchingPersons(rawName, viewer, config)
  if (candidates.length === 1) {
    const atom = candidates[0]
    return { status: 'resolved', atom, via: 'name', name: String(atom.title || rawName) }
  }
  if (candidates.length > 1) {
    return { status: 'ambiguous', name: rawName, candidates: candidates.map((atom) => ({ id: atom.id, title: String(atom.title || '') })) }
  }
  const generated = newPersonId(viewer, rawName)
  return generated ? { status: 'new', id: generated, name: rawName } : { status: 'unavailable', reason: 'viewer' }
}

/**
 * 合并别名：旧别名原样保留在前，只追加不删除；主人配置别名只加给配置绑定的那张卡。
 * 非主人卡永远不会被加上主人专属称呼；显式 id 写入时遇到的主人称呼直接忽略，不改 title。
 */
export function mergePersonAliases(atom, { viewer, rawName, ownerCard = false, config = activeConfig } = {}) {
  const existing = Array.isArray(atom?.aliases) ? atom.aliases.map(clampName).filter(Boolean) : []
  const list = [...new Set(existing)]
  const candidates = []
  const raw = clampName(rawName)
  if (ownerCard) {
    for (const owner of ownersInDomain(viewer, config)) {
      if (owner.id !== atom?.id) continue
      candidates.push(owner.name, ...owner.aliases)
    }
    // 配置称呼已覆盖主人别名（含大小写变体）；这里只补非主人称呼的额外叫法。
    if (raw && !isReservedOwnerAlias(raw, config) && foldName(raw) !== foldName(atom?.title)) candidates.push(raw)
  } else if (raw && !isReservedOwnerAlias(raw, config) && foldName(raw) !== foldName(atom?.title)) {
    candidates.push(raw)
  }
  // 新补的称呼不得抢占同域里另一张可见人物卡的标题或已有别名，避免把两个人误并成一名多主。
  const otherNames = new Set()
  const configuredNames = new Set()
  if (viewer && atom) {
    if (ownerCard) {
      for (const owner of ownersInDomain(viewer, config)) {
        if (owner.id !== atom.id) continue
        for (const value of [owner.name, ...owner.aliases]) configuredNames.add(foldName(value))
      }
    }
    for (const other of listAtoms()) {
      if (!other || other.id === atom.id || other.kind !== 'person' || other.forgotten || !visibleTo(other, viewer)) continue
      for (const value of [other.title, ...(Array.isArray(other.aliases) ? other.aliases : [])]) otherNames.add(foldName(value))
    }
  }
  for (const value of candidates) {
    const text = clampName(value)
    if (!text || list.some((x) => foldName(x) === foldName(text))) continue
    if (otherNames.has(foldName(text)) && !configuredNames.has(foldName(text))) continue
    if (list.length >= MAX_ALIASES) break
    list.push(text)
  }
  return list
}

/**
 * 共用写入路径（工具与面板）：先经 resolvePerson 确定目标，再创建或更新人物卡。
 * - 新卡带上 viewer 的 scope/chatKey/session 与会话来源；主人卡只用显式配置的 ID/规范名/别名。
 * - 已有卡只改印象、追加注记、补非主人专属别名、调重要度；不迁移、不改 ID、不删旧别名/原注记。
 * - 同名多义时不写任何内容并返回 candidates。
 * 返回 { ok:true, created, id, title, via, line, ownerCard } 或 { ok:false, error, candidates? }。
 */
export function writePersonRecord({ viewer, id = '', identity = '', name = '', impression = '', note = '', importance, stamp = '', now = Date.now(), touch = true, config = activeConfig } = {}) {
  const resolved = resolvePerson({ name, id, identity, viewer, config })
  if (resolved.status === 'unavailable') {
    return { ok: false, error: resolved.reason === 'missing-id' ? 'no-such-person' : 'unavailable', resolution: resolved }
  }
  if (resolved.status === 'invalid-name') return { ok: false, error: 'name-required', resolution: resolved }
  if (resolved.status === 'ambiguous') return { ok: false, error: 'ambiguous', candidates: resolved.candidates, resolution: resolved }
  const scope = viewer.scope
  const chatKey = scope === 'her' ? viewer.chatKey : ''
  const session = typeof viewer.session === 'string' ? viewer.session : ''
  const rawName = clampName(name)
  const cleanImpression = String(impression ?? '').trim().slice(0, 600)
  const cleanNote = String(note ?? '').trim().slice(0, 400)
  const line = cleanNote ? '- ' + stamp + ' ' + cleanNote : ''
  const numeric = importance == null || importance === '' ? NaN : Number(importance)
  const importanceValue = Number.isFinite(numeric) ? Math.min(1, Math.max(0, numeric)) : null
  if (resolved.status === 'new') {
    const ownerCard = Boolean(resolved.owner)
    const title = resolved.name
    const aliases = ownerCard ? [...new Set([title, ...resolved.owner.aliases])].slice(0, MAX_ALIASES) : [...new Set([rawName])]
    if (!resolved.id || getAtom(resolved.id) || isRemoved(resolved.id)) return { ok: false, error: 'unavailable' }
    const atom = insertAtom({
      id: resolved.id,
      kind: 'person',
      scope,
      chatKey,
      session,
      title,
      aliases,
      text: line,
      impression: cleanImpression,
      importance: importanceValue ?? 0.7,
      uses: 1,
      createdAt: now,
      lastUsedAt: now,
      source: {
        manual: true,
        kind: 'person',
        ...(chatKey ? { chatKey } : {}),
        ...(session ? { sessionId: session, originVersion: 16, originScope: scope } : {}),
      },
    })
    if (!atom) return { ok: false, error: 'unavailable' }
    return { ok: true, created: true, id: atom.id, title, via: 'new', line, ownerCard }
  }
  const atom = resolved.atom
  if (!modelMemory(atom, now)) return { ok: false, error: 'unavailable' }
  const ownerCard = (config.owners || []).some((owner) => owner.id === atom.id && domainKeyOf(owner) === domainKeyOf(viewer))
  const patch = {}
  if (cleanImpression) patch.impression = cleanImpression
  if (line) patch.appendNote = line
  if (importanceValue != null) patch.importance = importanceValue
  const aliases = mergePersonAliases(atom, { viewer, rawName, ownerCard, config })
  const knownAliases = Array.isArray(atom.aliases) ? atom.aliases : []
  if (aliases.length !== knownAliases.length || aliases.some((alias, index) => alias !== knownAliases[index])) patch.aliases = aliases
  if (Object.keys(patch).length && !updateAtom(atom.id, { ...patch, personDomain: {scope,chatKey} })) {
    return { ok: false, error: 'unavailable' }
  }
  if (touch) touchAtom(atom.id, 'recall', { explicit: false })
  return { ok: true, created: false, id: atom.id, title: String(atom.title ?? rawName), via: resolved.via, line, ownerCard }
}

/**
 * 通用 /edit 的接线守卫（由 index.js 的 /edit 调用）：
 * 非人物原子原样放行；人物原子拒绝把 title 改成配置保留的主人称呼，也拒绝改成与可见人物重名的称呼；
 * aliases 中只滤掉主人专属称呼与其他可见人物的名字（旧别名不删），其余字段照常。
 * 返回 { ok, reason?, patch }；!ok 时调用方应拒绝整次编辑。
 */
export function sanitizePersonPatch(atom, patch, viewer, config = activeConfig) {
  const input = patch && typeof patch === 'object' ? patch : {}
  if (!atom || atom.kind !== 'person') return { ok: true, patch: input }
  if (!usableViewer(viewer) || !visibleTo(atom, viewer)) return { ok: false, reason: 'not-visible', patch: input }
  const ownerCard = (config.owners || []).some((owner) => owner.id === atom.id && domainKeyOf(owner) === domainKeyOf(viewer))
  const others = listAtoms().filter((other) => other && other.id !== atom.id && other.kind === 'person' && !other.forgotten && visibleTo(other, viewer))
  const otherTitles = new Set(others.map((other) => foldName(other.title)).filter(Boolean))
  const otherNames = new Set()
  for (const other of others) for (const key of nameKeysOf(other)) otherNames.add(key)
  const next = { ...input }
  if (typeof input.title === 'string' && input.title.trim()) {
    const title = clampName(input.title)
    const unchanged = foldName(title) === foldName(atom.title)
    if (!ownerCard && !unchanged && isReservedOwnerAlias(title, config)) return { ok: false, reason: 'owner-alias', patch: next }
    if (!unchanged && otherNames.has(foldName(title))) return { ok: false, reason: 'name-conflict', patch: next }
  }
  if (Array.isArray(input.aliases)) {
    const ownTitle = foldName(typeof next.title === 'string' && next.title.trim() ? next.title : atom.title)
    const submitted = input.aliases.map(clampName).filter(Boolean)
      .filter((alias) => {
        const key = foldName(alias)
        if (isReservedOwnerAlias(alias, config) && !(ownerCard && ownerForAlias(alias, viewer, config)?.id === atom.id)) return false
        if (key !== ownTitle && (otherTitles.has(key) || otherNames.has(key))) return false
        return true
      })
    // 编辑只允许追加合法新称呼：历史别名（即使与别人重名）原样留在前面，不因提交列表省略而被删。
    const existing = Array.isArray(atom.aliases) ? atom.aliases.map(clampName).filter(Boolean) : []
    const merged = [...existing]
    const seen = new Set(merged.map(foldName))
    for (const alias of submitted) {
      if (seen.has(foldName(alias))) continue
      seen.add(foldName(alias))
      merged.push(alias)
    }
    next.aliases = merged
  }
  // 已配置主人卡的 title 改名不影响显式称呼保留：别名里始终保留配置称呼，旧别名不丢。
  if (ownerCard && Array.isArray(next.aliases)) {
    const seen = new Set(next.aliases.map(foldName))
    for (const owner of ownersInDomain(viewer, config)) {
      if (owner.id !== atom.id) continue
      for (const alias of [owner.name, ...owner.aliases]) {
        if (seen.has(foldName(alias))) continue
        seen.add(foldName(alias))
        next.aliases.push(alias)
      }
    }
  }
  return { ok: true, patch: next }
}

/**
 * 人物 <-> 事情：同一 scope + chatKey 域内，正文出现且只指向唯一人物的称呼才补一条 mention 边。
 * 旧边不删不改；已有边（包括旧的跨域边）保持原样；再次执行不重复写入。
 * 返回新建边数。
 */
export function linkPersonMentions(options = {}) {
  const { scope = null, viewer = null, config = activeConfig } = typeof options === 'string' ? { scope: options } : (options || {})
  const onlyDomain = viewer ? (usableViewer(viewer) ? domainKeyOf(viewer) : null) : undefined
  if (onlyDomain === null) return 0
  const now = Date.now()
  const atoms = listAtoms()
  const domainOf = (atom, project) => {
    const s = project?.scope
    if (!s) return null
    const chatKey = s === 'her' ? String(project.chatKey ?? '') : ''
    const projectedViewer = s === 'self' ? { scope: 'self', chatKey: '' } : { scope: 'her', chatKey }
    if (!visibleTo(atom, projectedViewer)) return null
    const key = domainKeyOf(projectedViewer)
    if (onlyDomain !== undefined && key !== onlyDomain) return null
    return { viewer: projectedViewer, key }
  }
  // 只看未遗忘、仍可阅读全文（level 0）的投影；消散、档案残影、已遗忘都不参与连边。
  const projectOf = (atom) => {
    const project = modelMemory(atom, now)
    return project && project.level === 0 ? project : null
  }
  const personsByDomain = new Map()
  for (const atom of atoms) {
    if (!atom || atom.kind !== 'person' || atom.forgotten) continue
    const project = projectOf(atom)
    if (!project) continue
    const domain = domainOf(atom, project)
    if (!domain) continue
    const ownerCard = (config.owners || []).some((owner) => owner.id === atom.id && domainKeyOf(owner) === domainKeyOf(domain.viewer))
    const names = new Set()
    const add = (value) => { const text = clampName(value); if (text.length >= 2) names.add(text) }
    add(project.title || atom.title)
    if (Array.isArray(atom.aliases)) for (const alias of atom.aliases) {
      // 历史误挂的主人称呼不再作为普通别名去连边；配置的主人卡按配置称呼连边。
      if (isReservedOwnerAlias(alias, config) && !ownerCard) continue
      add(alias)
    }
    if (ownerCard) {
      for (const owner of ownersInDomain(domain.viewer, config)) {
        if (owner.id !== atom.id) continue
        add(owner.name)
        for (const alias of owner.aliases) add(alias)
      }
    }
    if (!names.size) continue
    if (!personsByDomain.has(domain.key)) personsByDomain.set(domain.key, [])
    personsByDomain.get(domain.key).push({ id: atom.id, names })
  }
  if (!personsByDomain.size) return 0
  const known = new Set(listRelations().map((rel) => rel.from + '>' + rel.to))
  let created = 0
  for (const atom of atoms) {
    if (!atom || !['episode', 'diary', 'knowledge', 'memory', 'topic'].includes(atom.kind)) continue
    const project = projectOf(atom)
    if (!project) continue
    const domain = domainOf(atom, project)
    if (!domain || (scope && domain.viewer.scope !== scope)) continue
    const persons = personsByDomain.get(domain.key)
    if (!persons) continue
    const text = String(project.text ?? '')
    if (!text) continue
    const ownersOfName = new Map()
    for (const person of persons) for (const name of person.names) {
      if (!ownersOfName.has(name)) ownersOfName.set(name, new Set())
      ownersOfName.get(name).add(person.id)
    }
    const targets = new Set()
    for (const person of persons) {
      for (const name of person.names) {
        if (!text.includes(name)) continue
        if ((ownersOfName.get(name)?.size || 0) !== 1) continue
        targets.add(person.id)
      }
    }
    if (targets.has(atom.id)) targets.delete(atom.id)
    for (const target of targets) {
      const key = atom.id + '>' + target
      if (known.has(key)) continue
      const rel = upsertRelation({ from: atom.id, to: target, kind: 'mention', label: '提到', strength: 0.5 })
      if (!rel) continue
      known.add(key)
      created += 1
    }
  }
  return created
}
