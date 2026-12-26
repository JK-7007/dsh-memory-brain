// A small, derived incident ledger. Never put a failed turn in the conversation
// pool, and never store its prompt, tool arguments, result, error message or stack.
import { createHash, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { ROOT, sourceSnapshot } from './store.js'
import { isChatKey, sessionBinding } from './chat-map.js'
import { conflictingOrigin, verifiedOrigin } from './session-origin.js'
import { scopeOfSession, visibleTo } from './scope.js'
import { modelMemory } from './model-memory.js'
import { replaceVerified, withFileLease } from './file-transaction.js'

const hash = (...parts) => createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0,32)
const hex = v => typeof v === 'string' && /^[0-9a-f]{32}$/.test(v)
const object = v => v && typeof v === 'object' && !Array.isArray(v)
const ordinal = v => Number.isSafeInteger(v) && v >= 0
const instant = v => ordinal(v) && v > 0 && v <= 8.64e15
const token = v => typeof v === 'string' && /^[A-Za-z][A-Za-z0-9_.-]{0,47}$/.test(v)
const line = (v,max) => typeof v === 'string' && v.length <= max && !/[\u0000-\u001f\u007f]/.test(v)
const text = v => typeof v === 'string' ? v.trim().replace(/\s+/g,' ') : ''
const fail = code => ({ok:false,code})
const valid = v => v && !v.relaxed && !v.ownerView &&
  (v.scope === 'self' ? v.chatKey === '' : v.scope === 'her' && isChatKey(v.chatKey))
const partition = v => hash('failures-v1',v.scope,v.chatKey)
const pathOf = v => join(ROOT,'failures',partition(v)+'.json')
const idOf = (v,r) => hash(partition(v), r.space, r.kind, r.name.toLowerCase(), r.code)
const fields = {trigger:180,excluded:180,fix:240,proof:200,avoid:180,version:64}
const proofId = proof => hash('proof-v1',text(proof).normalize('NFKC').toLowerCase().replace(/[\s\u200b-\u200d\ufeff]/gu,''))
const validReview = review => object(review) && hex(review.anchor) && hex(review.revision) &&
  (review.priorProofs===undefined || (Array.isArray(review.priorProofs) && review.priorProofs.every(hex))) &&
  typeof review.verified === 'boolean' && (!review.verified || !!(review.fix && review.proof)) &&
  Object.entries(fields).every(([k,n]) => line(review[k],n))
function validEvent(row) {
  if (!object(row) || !hex(row.id) || !hex(row.space) || !instant(row.at) || !token(row.code)) return false
  if (row.kind === 'pitfall') return line(row.name,80) && row.name.trim() && row.code === 'NOTE'
  if (!token(row.name)) return false
  if (row.kind === 'memory') return true
  return ['tool','turn','cancel'].includes(row.kind) && typeof row.sid === 'string' && /^[\w-]{1,128}$/.test(row.sid)
    && ordinal(row.turn) && ordinal(row.seq) && typeof row.linked === 'boolean' && typeof row.laterSuccess === 'boolean'
}

function bytes(file) {
  try { return readFileSync(file,'utf8') } catch(e) { if (e.code !== 'ENOENT') throw e; return null }
}
function load(v,raw) {
  if (raw === null) return {v:1,partition:partition(v),events:[],reviews:{},retired:[]}
  const data = JSON.parse(raw)
  if (data?.v !== 1 || data.partition !== partition(v) || !Array.isArray(data.events) || !Array.isArray(data.retired) ||
      !data.retired.every(hex) || !object(data.reviews) || !Object.entries(data.reviews).every(([k,r])=>hex(k)&&validReview(r))) throw Error('bad-ledger')
  const seen = new Set(data.retired)
  for (const row of data.events) {
    if (!validEvent(row) || seen.has(row.id)) throw Error('bad-event')
    seen.add(row.id)
  }
  return data
}

function update(v, mutate, admit) {
  if (!valid(v) || !admit()) return fail('denied')
  const file=pathOf(v)
  try {
    return withFileLease(file,()=>{
      const prior=bytes(file), data=load(v,prior)
      if (!admit()) return fail('denied')
      const receipt=mutate(data)
      if (receipt?.ok && !receipt.unchanged) {
        replaceVerified(file,JSON.stringify(data),{beforeRename:()=>admit() && bytes(file)===prior})
      }
      return receipt
    })
  } catch(e) { return fail(e.code === 'EBUSY' ? 'busy' : 'unconfirmed') }
}

// Bind a complete turn once. Replaying an import or reloading a session uses
// the same event id. Workspace is only a grouping hint, never a permission.
export function recordFailures(viewer, sid, batches, cwd='') {
  const allow = () => sessionBinding(sid) === viewer.chatKey && verifiedOrigin(sid) === (viewer.scope==='self'?'desktop':'qq')
  if (!valid(viewer) || !allow()) return fail('denied')
  const space = hash('workspace', cwd || sid)
  return update(viewer, data => {
    const seen = new Set([...data.retired,...data.events.map(r=>r.id)])
    let added=0
    for (const {turn,incidents,linked} of batches) for (const item of incidents) {
      const {seq,at,kind,name,code}=item
      const id=hash('host',sid,seq)
      if (seen.has(id)) continue
      const row={id,space,sid,seq,turn,at,kind,name,code,linked:linked===true,laterSuccess:item.laterSuccess===true}
      if (!['tool','turn','cancel'].includes(kind) || !validEvent(row)) return fail('invalid')
      data.events.push(row);seen.add(id);added++
    }
    return {ok:true,added,unchanged:added===0}
  },allow)
}

// Only stable categories from the desktop maintenance layer. No error string,
// file name, chat id or payload is ever passed through from the failing task.
export function recordMaintenance(name,code='ERROR') {
  if (!['nightly','warm','daily','rollup','history','exchange','archive','import','capture','seed','diary','recall','journal','links','store'].includes(name)) return fail('invalid')
  const row={id:hash(randomUUID()),space:hash('maintenance'),at:Date.now(),kind:'memory',name,code}
  if (!validEvent(row)) return fail('invalid')
  return update({scope:'self',chatKey:''},data=>{data.events.push(row);return {ok:true}},()=>true)
}

function groupsFor(v,data,now) {
  const {atoms,removed}=sourceSnapshot()
  const groups=new Map(), origins=new Map()
  let cancelled=0
  for (const row of data.events) {
    let reference=''
    if (row.kind==='memory' || row.kind==='pitfall') {
      if (v.scope!=='self') continue
    } else {
      const {sid,turn}=row
      if (!origins.has(sid)) {
        const origin=verifiedOrigin(sid)
        const trusted=v.scope==='self' ? (!origin || origin==='desktop') : (origin==='qq' || scopeOfSession(sid)==='her')
        origins.set(sid,trusted && !conflictingOrigin(sid) && sessionBinding(sid)===v.chatKey)
      }
      if (!origins.get(sid)) continue
      const id=`ep:${sid}:${turn}`, source=atoms.get(id)
      if (removed.has(id) || (row.linked && !source)) continue
      if (source) {
        if (source.kind!=='episode' || source.session!==sid || source.editedAt || !visibleTo(source,v) || !modelMemory(source,now)) continue
        reference=id
      } else if (now-row.at>=130*86400000) continue
    }
    if (row.kind==='cancel') { cancelled++; continue }
    const key=idOf(v,row)
    let group=groups.get(key)
    if (!group) {
      group={id:key,kind:row.kind,name:row.name,code:row.code,count:0,firstAt:row.at,lastAt:row.at,events:[]}
      groups.set(key,group)
    }
    group.events.push({row,reference})
    group.firstAt=Math.min(group.firstAt,row.at);group.lastAt=Math.max(group.lastAt,row.at);group.count++
  }
  const list=[...groups.values()]
  const stats={total:0,unique:list.length,repeated:0,verified:0,cancelled,byKind:{tool:0,turn:0,memory:0,pitfall:0}}
  for (const g of list) {
    g.events.sort((a,b)=>b.row.at-a.row.at || (b.row.seq??0)-(a.row.seq??0) || b.row.id.localeCompare(a.row.id))
    const last=g.events[0].row
    const review=data.reviews[g.id]
    // An annotation belongs to one actual occurrence. Hiding or removing its
    // source also invalidates the annotation, even if the group still exists.
    const live=review && g.events.some(e=>e.row.id===review.anchor) ? review : null
    g.status=live && live.anchor!==last.id ? 'recurred' : live?.verified ? 'verified' : 'open'
    g.revision=hash(g.id,g.events.map(e=>e.row.id),review?.revision)
    g.laterSuccess=last.laterSuccess===true
    if (live) g.review=Object.fromEntries(Object.keys(fields).map(k=>[k,live[k]]))
    stats.total+=g.count;stats.byKind[g.kind]+=g.count
    stats.repeated+=g.count-1
    if (g.status==='verified') stats.verified++
  }
  list.sort((a,b)=>b.lastAt-a.lastAt || a.id.localeCompare(b.id))
  return {list,stats}
}

// UI and agent share this projection. Only the desktop owner can confirm a
// proposed fix. A successful invocation alone is not evidence of a repair.
export function failureOperation(viewer,input={}, {admit=()=>true, owner=false, sourceId, now=Date.now()}={}) {
  if (!valid(viewer) || !admit()) return fail('denied')
  if (!object(input)) return fail('invalid')
  const {action='list',id,revision,offset=0,limit=12,query='',filter='all'}=input
  if (action==='list' || action==='stats') {
    if (!ordinal(offset) || !ordinal(limit) || limit<1 || limit>50 || !line(query,80) || !['all','open','verified','repeat'].includes(filter)) return fail('invalid')
    try {
      const {list,stats}=groupsFor(viewer,load(viewer,bytes(pathOf(viewer))),now)
      if (!admit()) return fail('denied')
      if (action==='stats') return {ok:true,stats}
      const needle=query.trim().toLowerCase()
      const matches=list.filter(g=>(!id || g.id===id) && (filter==='all' || (filter==='repeat' ? g.count>1 : filter==='open' ? g.status!=='verified' : g.status==='verified')) &&
        [g.name,g.code,...Object.values(g.review??{})].join(' ').toLowerCase().includes(needle))
      const items=matches.slice(offset,offset+limit).map(({events,...g})=>({ ...g,
        sources:events.slice(0,id?20:1).map(({row,reference})=>({at:row.at,turn:row.turn,seq:row.seq,
          ...(reference && sourceId ? {ref:sourceId(reference)} : {})})) }))
      return {ok:true,stats,matched:matches.length,items,offset}
    } catch { return fail('unavailable') }
  }
  if (viewer.scope!=='self' || (action==='verify' && !owner)) return fail('denied')
  if (!['record','review','verify','withdraw'].includes(action)) return fail('invalid')
  return update(viewer,data=>{
    if (action==='record') {
      const name=text(input.title), key=input.requestId
      if (!line(name,80) || !name || typeof key!=='string' || !/^[\w.-]{8,128}$/.test(key)) return fail('invalid')
      const eventId=hash('manual',key)
      const row={id:eventId,kind:'pitfall',name,code:'NOTE',at:now,space:hash('desktop-notes')}
      if (!validEvent(row)) return fail('invalid')
      const prior=data.events.find(e=>e.id===eventId)
      if (data.retired.includes(eventId) || (prior && prior.name!==name)) return fail('conflict')
      if (!prior) data.events.push(row)
      return {ok:true,id:idOf(viewer,row),unchanged:!!prior}
    }
    if (!hex(id) || !hex(revision)) return fail('invalid')
    const group=groupsFor(viewer,data,now).list.find(item=>item.id===id)
    if (!group || group.revision!==revision) return fail('conflict')
    // A recurrence reopens investigation, not the right to erase a previously
    // confirmed review. This also protects a review whose anchor is now hidden.
    const previous=data.reviews[id]
    if ((previous?.verified || previous?.priorProofs?.length) && !owner) return fail('denied')
    if (action==='withdraw') {
      const hidden=new Set(group.events.map(e=>e.row.id))
      data.events=data.events.filter(e=>!hidden.has(e.id))
      data.retired.push(...hidden);delete data.reviews[id]
      return {ok:true,withdrawn:hidden.size}
    }
    const review={anchor:group.events[0].row.id,revision:hash(randomUUID()),verified:action==='verify'}
    // Never allow a saved draft to launder a prior occurrence's proof. Only
    // fingerprints cross the event boundary; stale evidence is not projected.
    const prior=new Set(previous?.priorProofs)
    const changed=previous && previous.anchor!==review.anchor
    for (const [key,n] of Object.entries(fields)) {
      if (input[key]!==undefined && typeof input[key]!=='string') return fail('invalid')
      review[key]=text(input[key] ?? (changed && key==='proof' ? '' : group.review?.[key]))
      if (!line(review[key],n)) return fail('invalid')
    }
    // A verified E1 replaced by E2 on the same occurrence is still spent. A
    // metadata edit with unchanged evidence is not a replacement.
    if (previous?.proof && (changed || (previous.verified &&
        (!review.verified || proofId(previous.proof)!==proofId(review.proof))))) prior.add(proofId(previous.proof))
    if (prior.size) review.priorProofs=[...prior]
    if (prior.has(proofId(review.proof)) || proofId(review.proof)===proofId('')) {
      if (review.verified) return fail('evidence-required')
      review.proof=''
    }
    if (!validReview(review)) return fail('evidence-required')
    data.reviews[id]=review
    return {ok:true,id,status:review.verified?'verified':'open'}
  },admit)
}
