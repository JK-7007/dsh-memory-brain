// A desktop project is an explicit, stable reference set, not a working directory.
// The side file contains offsets + source fingerprints. Deliver only live quotations.
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { lstatSync, readFileSync, writeFileSync } from 'node:fs'
import { ROOT, getAtom, getPersistedAtom, listAtoms } from './store.js'
import { modelMemory } from './model-memory.js'
import { memoryViewer } from './viewer.js'
import { visibleTo } from './scope.js'
import { conflictingOrigin, verifiedOrigin } from './session-origin.js'
import { replaceVerified, withFileLease } from './file-transaction.js'
import { readEvidence, evidenceAnswer, shadowTurn, reportedDirective } from './evidence.js'

import { projectSnapshot, sealSnapshot, invalidReceipt, validateReceipt, digestText, quarterEstimate, SNAPSHOT_SCHEMA } from './host-receipt.js'

export const PROJECT_FILE = join(ROOT, 'project-cards.v1.json')
// Absence used to mean opt-out. Once a catalog has existed it can also mean
// a partial restore; do not repopulate a revoked card from the old hot cache.
const marker = PROJECT_FILE+'.enabled'
const nextHead = join(ROOT,'project-control.v2.head')
// Only an explicit revoke can settle competing decisions. A v1 retirement
// without its reason is still private, but cannot vote for another source.
function validRetirements(c) {
  if (!Array.isArray(c.retired) || !c.retired.every(validSource)) return false
  const hidden=new Set(c.retired)
  if (c.refs.some(r=>hidden.has(r.source))) return false
  if (!Object.hasOwn(c,'explicitRevoked')) return true
  const revoked=c.explicitRevoked
  return Array.isArray(revoked) && revoked.length<=hidden.size && new Set(revoked).size===revoked.length &&
    revoked.every(id=>hidden.has(id))
}
const self = { scope:'self', chatKey:'' }
const slots = { goal:'目标', stage:'阶段', next:'下一步', done:'已做记录', todo:'待办', pending:'待定', constraint:'约束', artifact:'产物' }
const keys = Object.keys(slots)
const validId = v => typeof v==='string' && /^project:[a-z0-9][a-z0-9_-]{2,58}[a-z0-9]$/.test(v)
const validSource = v => typeof v==='string' && /^[\w:.-]{1,200}$/.test(v)
const line = (v,max=64) => typeof v==='string' && v.length>=2 && v.length<=max && v===v.trim() && !/[\x00-\x1f\x7f<>]/.test(v)
const validAliases = v => Array.isArray(v) && v.length<=10 && v.every(a=>line(a,48))
const hash = data => createHash('sha256').update(JSON.stringify(data)).digest('hex')
const norm = s => String(s || '').normalize('NFKC').toLowerCase().replace(/\s+/g,'')
const fail = code => ({ok:false,code})
const isDesktop = session => memoryViewer(session)?.scope==='self'
const sourceHash = a => hash([a.id,a.kind,a.session,a.title,a.text,a.gist,a.raw,a.keywords,a.createdAt,a.editedAt,a.source])
const validCard = c => validId(c?.id) && line(c.name) && validAliases(c.aliases) &&
  Number.isSafeInteger(c.revision) && c.revision>0 && ['active','closed'].includes(c.status) &&
  Array.isArray(c.refs) && c.refs.length<=keys.length && new Set(c.refs.map(r=>r.key)).size===c.refs.length &&
  c.refs.every(r=>keys.includes(r.key) && validSource(r.source) && /^[a-f0-9]{64}$/.test(r.digest) &&
    Number.isSafeInteger(r.start) && r.start>=0 && Number.isSafeInteger(r.length) && r.length>=2 && r.length<=220) &&
  validRetirements(c)

function bytes() {
  const info=lstatSync(PROJECT_FILE,{throwIfNoEntry:false})
  const flag=lstatSync(marker,{throwIfNoEntry:false})
  // A v2 witness alone is still evidence of a catalog. Do not start an empty
  // v1 over it, serve old paragraphs, or attempt an automatic format upgrade.
  if (lstatSync(nextHead,{throwIfNoEntry:false}) || lstatSync(nextHead+'.pending',{throwIfNoEntry:false}) ||
      !!info!==!!flag || (flag && (!flag.isFile() || flag.isSymbolicLink() || flag.nlink!==1 ||
      flag.size!==2 || readFileSync(marker,'utf8')!=='1\n'))) {
    throw Object.assign(Error('incomplete project catalog'),{code:'PROJECT_INCOMPLETE'})
  }
  if (!info) {
    return null
  }
  if (!info.isFile() || info.isSymbolicLink() || info.nlink!==1 || info.size>2097152) throw Error('invalid project file')
  return readFileSync(PROJECT_FILE,'utf8')
}
function load(raw=bytes()) {
  if (raw===null) return []
  const db=JSON.parse(raw)
  if (db?.schema!==1 || !Array.isArray(db.cards) || !db.cards.length || db.cards.length>250 || !db.cards.every(validCard) ||
    new Set(db.cards.map(c=>c.id)).size!==db.cards.length) throw Error('invalid project cards')
  const owners=new Map()
  for (const c of db.cards) for (const id of [...c.retired,...c.refs.map(r=>r.source)]) {
    if (owners.has(id) && owners.get(id)!==c.id) throw Error('conflicting project sources')
    owners.set(id,c.id)
  }
  return db.cards
}

// Authority comes from the host and the original memory, never from the query or cwd.
function eligible(a,id,now) {
  if (!a || !visibleTo(a,self) || !['episode','knowledge','memory','document'].includes(a.kind) ||
      a.createdAt>now || a.editedAt || modelMemory(a,now)?.level!==0 ||
      (a.source?.projectId!=null && a.source.projectId!==id)) return false
  const sid=a.session || a.source?.sessionId
  if (sid && (conflictingOrigin(sid) || verifiedOrigin(sid)==='qq')) return false
  return a.kind!=='episode' || (!!sid && a.source?.originVersion===16 && a.id===`ep:${sid}:${a.source.turn}`)
}
function materializeRows(c,now) {
  const fields=[]
  for (const r of c.refs) {
    const a=getAtom(r.source)
    if (!eligible(a,c.id,now) || sourceHash(a)!==r.digest) continue
    const text=a.text.slice(r.start,r.start+r.length)
    if (text.length===r.length && line(text,220)) fields.push({key:r.key,source:r.source,text,digest:r.digest,start:r.start,length:r.length})
  }
  return fields
}
const materialize = (c,now) => materializeRows(c,now).map(({key,source,text})=>({key,source,text}))
const meta = c => ({id:c.id,name:c.name,aliases:c.aliases,status:c.status,revision:c.revision})
const bareContinuation = q => /^(?:继续|接着|接着做|下一步|继续吧|接续)[呀吧。!！?？\s]*$/u.test(String(q || '').trim())
// A project name is only the subject, not the intent. Remove it before testing
// the request, especially when the registered name contains words like 进度.
const nonTask=/(?:翻译|译成|转译|润色|改写|逐字|复述|照抄|引用|举例|暂停|先不做|暂缓|别再提|只是提到|translate|paraphrase|rewrite|```|<system|[“「『‘"'`][^”」』’"'`]{0,300}(?:继续|接着|接续|恢复|开工|resume|continue))/iu
const negated=/(?:不要|不想|不打算|不必|不许|请勿|勿|别|不(?!知道|清楚)|无需|不用|停止|取消|放弃|禁止|没打算|没有要求|并未要求)[^。！？!?;；\n]{0,24}(?:继续|接着|接续|恢复|重启|开工|跟进|推进|回顾|改做|切换到|切回|转到|换到|查询|查看|调取|加载|提取|告诉|讲|展示|显示|汇报|知道|给我看|查一下|介绍)|\b(?:do\s+not|don't|not|never|stop|cancel|avoid)\b[^.!?;\n]{0,24}\b(?:resume|continue|restart|load|show|tell|report|switch)\b/iu
function requested(q,found){
  if(typeof q!=='string'||!q.trim()||q.length>1600)return false
  const plain=q.normalize('NFKC').toLowerCase()
  if(nonTask.test(plain)||negated.test(plain)||negated.test(norm(plain)))return false
  if(!found.length)return bareContinuation(q)
  const names=[...new Set(found.flatMap(c=>[c.id,c.name,...c.aliases]).map(norm))].sort((a,b)=>b.length-a.length)
  let masked=norm(plain)
  if(masked.includes('\u0000'))return false
  for(const name of names)masked=masked.replaceAll(name,'\u0000')
  const action=/(?:继续|接着|接续|恢复|重启|开工|跟进|推进|回顾|改做|切换到|切回|转到|换到|resume|continue)(?:上次的?|之前的?|来|做|一下|推进|开发|处理|这个|那个|我们|咱们|的|[:：,，])*\u0000|\u0000(?:这个|那个|项目|我们|咱们|现在|今天|就|还|再|呢|[,，:：])*(?:继续|接着|接续|恢复|重启|开工|跟进|推进|resume|continue)/u
  const status=/(?:进度|进展|下一步|到哪|停哪|待办|接下来|之前定|还记得|怎么定|已定|未定|定稿|改口|目标是什么|目标是啥|status)/u
  const requirement=/\u0000(?:这个|那个|的|本)?项目[^,;。!?\n]{0,36}(?:必须|只能|一律|务必|不得|禁止|不许)/u
  const indirect=/(?:看到|听说|听到|新闻|报道|转述|提到|据说|[他她]说|别人说|举例|假如|如果|要是|[“「『‘"'`])/u
  const declined=/(?:不要|不必|无需|不想|请勿|不用|禁止|先别|别再|别(?:去|帮我|给我|替我)?(?:查询?|看|说|提|讲|搜|调|翻|找|读)|暂不|免了)/u
  return masked.split(/[。!?;\n]/u).some(clause=>clause.includes('\u0000') && !indirect.test(clause) && !reportedDirective(clause) &&
    (action.test(clause)||requirement.test(clause)||status.test(clause)&&!declined.test(clause)))
}
function matches(cards,q) {
  const text=norm(q)
  if (!text) return []
  const raw=String(q).normalize('NFKC').toLowerCase()
  const ids=[...new Set(raw.match(/(?<![a-z0-9:_-])project:[a-z0-9_-]+/g) || [])]
  // An explicit stable project id is authoritative and resolves same-name aliases.
  if (ids.length) {
    const resolved=cards.filter(c=>ids.includes(c.id))
    return resolved.length===ids.length ? resolved : []
  }
  return cards.filter(c=>[c.name,...c.aliases].some(a=>{
    const word=norm(a)
    if (!/^[a-z0-9_-]+$/.test(word)) return text.includes(word)
    return new RegExp(`(?<![a-z0-9_-])${word}(?![a-z0-9_-])`).test(raw)
  }))
}
// Only bind a turn with one explicit subject. Bare continuation can reuse a
// previously resolved subject within this session; a topic change clears it.
export function identifyProject(session, text, prior=null) {
  if (!isDesktop(session) || !text || text.length>1600) return null
  try {
    const cards=load(), found=matches(cards,text)
    if(!requested(text,found))return null
    const c=found.length===1 ? found[0] : !found.length && bareContinuation(text)
      ? cards.find(p=>p.id===prior) : null
    return c?.status==='active' && materialize(c,Date.now()).length ? c.id : null
  } catch { return null }
}

// Edit fields independently. A missing, expired or superseded quote must NOT
// select an older version as its replacement. Retiring a source is irreversible.
export function projectOperation(session,input={},now=Date.now()) {
  if (!isDesktop(session)) return fail('denied')
  if (!input || typeof input!=='object' || Array.isArray(input)) return fail('invalid')
  const {action='list',id,revision,name,aliases,source,fields}=input
  try {
    if (action==='list' || action==='get' || action==='history') {
      const version=bytes(), cards=load(version)
      if (action==='list') {
        const offset=Number.isSafeInteger(input.offset)&&input.offset>=0?input.offset:0
        const selected=input.query ? matches(cards,input.query) : cards
        const page=selected.slice(offset,offset+12)
        const views=page.map(c=>({...meta(c),available:!!materialize(c,now).length}))
        if(bytes()!==version || !isDesktop(session))return fail('changed')
        return {ok:true,total:selected.length,cards:views}
      }
      const c=cards.find(c=>c.id===id)
      if (!c) return fail('not-found')
      const rows=materialize(c,now)
      if (action==='history') {
        if (c.status!=='active' || !rows.length) return fail('inactive')
        const offset=Number.isSafeInteger(input.offset)&&input.offset>=0?input.offset:0
        const base=evidenceWindow(c,session,now)
        const available=readEvidence({...base,projectKey:c.id,query:input.query||null})
          .filter(e=>e.level===0 && e.label && e.source?.projectId===c.id && e.sourceAtomId===atomOf(e) &&
            (e.author!=='user' || userQuote(e)))
          .sort((a,b)=>b.at-a.at || b.seq-a.seq || b.clauseStart-a.clauseStart)
        const entries=available.slice(offset,offset+8).map(e=>({source:atomOf(e),seq:e.seq,clause:e.clauseIndex,
          author:e.author,kind:e.kind,status:e.status,quote:e.label,temporary:!!e.temporary,...(e.subject?{subject:e.subject}:{})}))
        if (bytes()!==version || !isDesktop(session)) return fail('changed')
        return {ok:true,total:available.length,entries,notice:'历史索引仅供核对；提议、冲突和旧版不是定稿；执行记录不代表验收。'}
      }
      if(bytes()!==version || !isDesktop(session))return fail('changed')
      return {ok:true,...meta(c),fields:rows,hidden:c.refs.length-rows.length}
    }
    if (!validId(id) || !['create','update','close','reopen','revoke'].includes(action)) return fail('invalid')
    return withFileLease(PROJECT_FILE,()=>{
      const raw=bytes(), cards=load(raw), found=cards.find(c=>c.id===id)
      if (raw===null && listAtoms().some(a=>a.source?.projectId)) return fail('catalog-incomplete')
      if (action==='create' ? !!found : !found || found.revision!==revision) return fail('revision-conflict')
      const c=found || {id,name,aliases:[],status:'active',revision:0,refs:[],retired:[]}
      if (!found) cards.push(c)
      if (action==='close' || action==='reopen') c.status=action==='close'?'closed':'active'
      else if (action==='revoke') {
        if (!validSource(source) || (!c.refs.some(r=>r.source===source) && getAtom(source)?.source?.projectId!==id)) return fail('not-found')
        c.refs=c.refs.filter(r=>r.source!==source)
        if (!c.retired.includes(source)) c.retired.push(source)
        const explicit=c.explicitRevoked??=[]
        if (!explicit.includes(source)) explicit.push(source)
      } else {
        if (name!==undefined) c.name=name
        if (aliases!==undefined) c.aliases=aliases
        if (fields!==undefined) {
          if (!fields || typeof fields!=='object' || Array.isArray(fields) || !Object.keys(fields).length || !validSource(source) || c.retired.includes(source)) return fail('invalid')
          const a=getAtom(source), persisted=getPersistedAtom(source)
          if (!eligible(a,id,now) || !persisted || persisted.text!==a.text || persisted.editedAt || persisted.forgotten ||
            cards.some(p=>p!==c && (p.retired.includes(source)||p.refs.some(r=>r.source===source)))) return fail('source-unavailable')
          const oldSources=new Set(c.refs.map(r=>r.source))
          for (const [key,value] of Object.entries(fields)) {
            if (!keys.includes(key) || !line(value,220)) return fail('invalid-quote')
            const start=a.text.indexOf(value)
            if (start<0) return fail('quote-not-found')
            // Fields are handoff notes, never a way to mint an owner decision.
            c.refs=c.refs.filter(r=>r.key!==key)
            c.refs.push({key,source,start,length:value.length,digest:sourceHash(a)})
          }
          // Superseded notes must not resurface through the generic recent list.
          for (const prior of oldSources) if (!c.refs.some(r=>r.source===prior) && !c.retired.includes(prior)) c.retired.push(prior)
        }
        if (!c.refs.length || (!fields && !name && !aliases)) return fail('missing-source')
      }
      c.revision++
      if (!validCard(c) || cards.length>250) return fail('invalid-card')
      const data=JSON.stringify({schema:1,cards})
      if (Buffer.byteLength(data)>2097152) return fail('full')
      load(data)
      // Stage, sync and verify the catalog before opting in. If publication
      // itself is interrupted after creating the marker, keep it for recovery.
      replaceVerified(PROJECT_FILE,data,{beforeRename:()=>{
        if (bytes()!==raw || !isDesktop(session)) return false
        if (fields) {
          const rows=materialize(c,now).filter(r=>r.source===source)
          if (!Object.entries(fields).every(([k,v])=>rows.some(r=>r.key===k && r.text===v))) return false
        }
        if (raw===null) writeFileSync(marker,'1\n',{flag:'wx',mode:0o600})
        return true
      }})
      if (bytes()!==data) return fail('unconfirmed')
      return {ok:true,...meta(c)}
    })
  } catch(e) {
    if (e.code==='PROJECT_INCOMPLETE') return fail('catalog-incomplete')
    return fail(e.code==='EBUSY'?'busy':'unconfirmed')
  }
}

const atomOf = entry => `ep:${entry.sessionId}:${entry.turn}`
function userQuote(e) {
  const a=getAtom(atomOf(e)), span=a?.source?.userSpans?.[e.messageIndex]
  if (!span || !Number.isSafeInteger(e.seq) || span.seq!==e.seq || !a.raw || !Number.isSafeInteger(span.start) ||
      !Number.isSafeInteger(span.length) || span.start<0 || !Number.isSafeInteger(e.clauseStart) || e.clauseStart<0 ||
      !Number.isSafeInteger(e.clauseEnd) || e.clauseEnd>span.length || e.clauseEnd<=e.clauseStart) return false
  return a.raw.slice(span.start+e.clauseStart,span.start+e.clauseEnd)===e.label
}
function evidenceWindow(c,session,now) {
  const retired=new Set(c.retired)
  const allowedSourceIds=listAtoms().filter(a=>a.source?.projectId===c.id && a.kind==='episode' && !retired.has(a.id) && eligible(a,c.id,now)).map(a=>a.id)
  const catalog={explicitRevoked:new Set(c.explicitRevoked??[]),names:[c.id,c.name,...c.aliases]}
  return {scope:'self',viewer:self,now,currentProject:c.id,sessionId:session.id,allowedSourceIds,catalog}
}
// The same live catalog controls writes AND reads. Hold its lease before
// entering the evidence lease; a revoke cannot interleave with resolution.
export function captureProjectEvidence(session,input) {
  const skipped={skipped:'binding'}
  if (!isDesktop(session) || session.id!==input?.sessionId || !validId(input.projectKey) || input.scope!=='self')return skipped
  return withFileLease(PROJECT_FILE,()=>{
    const raw=bytes(), c=load(raw).find(x=>x.id===input.projectKey), now=Date.now()
    if (!c || c.status!=='active' || !materialize(c,now).length || !isDesktop(session))return skipped
    const base=evidenceWindow(c,session,now)
    const current=`ep:${session.id}:${input.turn}`, allowed=new Set(base.allowedSourceIds)
    if (!allowed.has(current))return skipped
    const window={allowed,catalog:base.catalog,eligible:a=>a.source?.projectId===c.id && eligible(a,c.id,Date.now()),
      valid:()=>isDesktop(session) && bytes()===raw && !!materialize(c,Date.now()).length}
    return shadowTurn({...input,projectBound:true,viewer:self,window})
  })
}
function currentDecisions(c,session,query,now) {
  const base=evidenceWindow(c,session,now), allowed=new Set(base.allowedSourceIds)
  if (!allowed.size) return []
  const ranked=evidenceAnswer({...base,query}).items
  const priority=new Set(ranked.filter(r=>r.kind==='prefer').map(r=>r.entry.key))
  const entries=readEvidence({...base,projectKey:c.id}).filter(e=>allowed.has(atomOf(e)) && e.projectKey===c.id && e.level===0 && e.label &&
    e.readable===true && e.sourceValid===true && e.source?.projectId===c.id && e.sourceAtomId===atomOf(e) &&
    e.author==='user' && !e.temporary && e.isCurrent && ['decision','constraint'].includes(e.kind) && e.status==='confirmed' && e.polarity==='positive' && userQuote(e))
  entries.sort((a,b)=>Number(b.kind==='decision')-Number(a.kind==='decision') || Number(priority.has(b.key))-Number(priority.has(a.key)) || b.at-a.at || b.seq-a.seq || b.clauseStart-a.clauseStart)
  return entries.map(e=>{
    const source=atomOf(e), a=getAtom(source), span=a?.source?.userSpans?.[e.messageIndex]
    const offset=(span?.start ?? 0)+e.clauseStart, length=e.clauseEnd-e.clauseStart
    const subject=e.subject ? {...e.subject,digest:sourceHash(getAtom(e.subject.source)),textDigest:digestText(e.subject.text)} : null
    return {
      key:e.kind==='decision'?'decision':'userConstraint', source, seq:e.seq,
      text:e.label, digest:sourceHash(a), ...(subject?{subject}:{}),
      clauseStart:e.clauseStart, clauseEnd:e.clauseEnd, offset, length,
      evidenceId:`witness:${source}#${e.seq}:${e.clauseStart}-${e.clauseEnd}`,
      raw:`${source} #${e.seq}`, pointerKind:'ep',
    }
  })
}

// A trace is not an archive: on revocation or a card edit, old hit details must
// disappear even when the owner keeps the original in the ordinary memory map.
export function traceProjectRevision(a) {
  try {
    const cards=load(), id=a.source?.projectId
    const c=cards.find(p=>p.id===id || p.retired.includes(a.id) || p.refs.some(r=>r.source===a.id))
    if (!c) return id ? null : ''
    if (c.status!=='active' || c.retired.includes(a.id) || !eligible(a,c.id,Date.now())) return null
    const rows=materialize(c,Date.now())
    return rows.length && (id===c.id || rows.some(r=>r.source===a.id)) ? c.id+':'+c.revision : null
  } catch { return null }
}
function fieldSnapshotRow(r,card,snapshotOrdinal) {
  return {
    kind:'field', key:r.key, source:r.source, seq:null, clauseStart:null, clauseEnd:null,
    offset:r.start, start:r.start, length:r.length, raw:r.source,
    pointerKind:r.source.startsWith('ep:')?'ep':'note', text:r.text, textDigest:digestText(r.text), digest:r.digest,
    evidenceId:`field:${r.key}:${r.source}:${r.start}-${r.length}`,
    projectId:card.id, revision:card.revision, snapshotOrdinal,
  }
}
function witnessSnapshotRow(d,card,snapshotOrdinal) {
  return {
    kind:'witness', key:d.key, source:d.source, seq:d.seq, clauseStart:d.clauseStart, clauseEnd:d.clauseEnd,
    offset:d.offset, length:d.length, raw:d.raw, pointerKind:'ep', text:d.text, textDigest:digestText(d.text), digest:d.digest,
    ...(d.subject?{subject:d.subject}:{}),
    evidenceId:d.evidenceId, projectId:card.id, revision:card.revision, snapshotOrdinal,
  }
}
function orderedSnapshotRows(card,fields,decisions,snapshotOrdinal) {
  const f=k=>fields.filter(r=>r.key===k).map(r=>fieldSnapshotRow(r,card,snapshotOrdinal))
  const w=decisions.map(d=>witnessSnapshotRow(d,card,snapshotOrdinal))
  return [...f('stage'),...f('next'),...w.slice(0,1),...f('pending'),...f('goal'),...f('done'),
    ...f('constraint'),...f('todo'),...w.slice(1),...f('artifact')]
}
const sameJson=(a,b)=>JSON.stringify(a)===JSON.stringify(b)

// Re-read the live catalog and evidence after building. Any revision, status, retired/ref,
// per-field fingerprint, clause range or current witness-set change discards the projection.
function verifyProjectSnapshot(snapshot,{session,q,now,raw,card}) {
  if (!isDesktop(session)) return false
  const raw2=bytes()
  if (raw2!==raw) return false
  const cards2=load(raw2), c2=cards2.find(c=>c.id===card.id)
  if (!c2 || c2.status!=='active' || c2.revision!==card.revision || c2.name!==card.name) return false
  if (!sameJson(c2.refs,card.refs) || !sameJson(c2.retired,card.retired)) return false
  const rows2=materializeRows(c2,now), dec2=currentDecisions(c2,session,q,now)
  const expectedRows=orderedSnapshotRows(c2,rows2,dec2,snapshot.snapshotOrdinal)
  if (!sameJson(snapshot.rows,expectedRows)) return false
  const expectedRetracted=[...new Set(c2.retired.filter(s=>typeof s==='string' && s.startsWith('ep:')))]
  if (!sameJson(snapshot.retractedWitnesses,expectedRetracted)) return false
  if (!sameJson(snapshot.currentWitnesses,expectedRows.filter(r=>r.kind==='witness').map(r=>r.evidenceId))) return false
  if (snapshot.project?.id!==c2.id || snapshot.project?.name!==c2.name || snapshot.project?.revision!==c2.revision) return false
  for (const row of expectedRows) {
    const a=getAtom(row.source)
    if (!a || !eligible(a,c2.id,now) || sourceHash(a)!==row.digest) return false
    const original=row.kind==='witness'?a.raw:a.text
    const quote=original?.slice(row.offset,row.offset+row.length)
    if (quote!==row.text || quote.length!==row.length || digestText(quote)!==row.textDigest) return false
    if(row.subject){
      const s=row.subject, parent=getAtom(s.source)
      if(!eligible(parent,c2.id,now) || parent.source?.projectId!==c2.id || c2.retired.includes(s.source) ||
          sourceHash(parent)!==s.digest || parent.raw?.slice(s.offset,s.offset+s.length)!==s.text ||
          !parent.source.userSpans?.some(span=>span.seq===s.seq && s.offset>=span.start && s.offset+s.length<=span.start+span.length))return false
    }
  }
  return isDesktop(session) && bytes()===raw
}

// One snapshot, one pure projection: both projectPlan.text/items/parts/tokens and receipt.*
// are produced from the same approved items; no second catalog read or second renderer.
export function projectHostProjection(session,query='',limit=1600,estimate=quarterEstimate,opts={}) {
  if (!isDesktop(session)) return null
  const q=typeof query==='string'?query:''
  const requestId=opts.requestId ?? (typeof session.id==='string'?session.id:'project-host')
  const snapshotOrdinal=Number.isSafeInteger(opts.snapshotOrdinal)&&opts.snapshotOrdinal>=1?opts.snapshotOrdinal:1
  const messageIndex=Number.isInteger(opts.messageIndex)?opts.messageIndex:null
  const budget=Number.isSafeInteger(limit)&&limit>0?limit:0
  const measure=typeof estimate==='function'?estimate:quarterEstimate
  const now=opts.now ?? Date.now(), manual=!!opts.manual, current=opts.current ?? null
  // `current` is only a hint. Bare continuation may reuse it only when the host marked it
  // as the authorized prior binding; a topic change or unknown project never carries it.
  const currentAuthorized=opts.currentAuthorized===true
  const makeSnap=(mode,extra={})=>sealSnapshot({
    schema:SNAPSHOT_SCHEMA, requestId, snapshotOrdinal, messageIndex, mode,
    project:null, protectedIds:[], candidates:[], rows:[], retractedWitnesses:[], currentWitnesses:[],
    budget, match:'session', errors:[], ...extra,
  })
  const fail=errors=>{
    const receipt=invalidReceipt({requestId,snapshotOrdinal,messageIndex,errors,budget})
    const hostSnapshot=makeSnap('invalid',{errors:[...new Set(errors)]})
    return {plan:{status:'unavailable',receipt},receipt,hostSnapshot}
  }
  if(!budget)return fail(['budget-too-small'])
  const finish=hostSnapshot=>{
    const out=projectSnapshot(hostSnapshot,{estimate:measure})
    if (out.plan?.status!=='unavailable') {
      const check=validateReceipt(out.receipt,{hostSnapshot,estimate:measure})
      if (!check.ok || !check.verified) return fail(['internal-validation-failed',...check.errors])
    }
    if (out.plan && (out.plan.status==='none'||out.plan.status==='inactive')) out.plan.protectedIds=new Set(hostSnapshot.protectedIds)
    return {plan:out.plan,receipt:out.receipt,hostSnapshot}
  }
  try {
    const raw=bytes(), cards=load(raw)
    if (!cards.length) {
      if (raw!==null || listAtoms().some(a=>a.source?.projectId)) return fail(['catalog-unavailable'])
      const hostSnapshot=makeSnap('none',{protectedIds:[]})
      const out=projectSnapshot(hostSnapshot,{estimate:measure})
      return {legacyNull:true,plan:null,receipt:out.receipt,hostSnapshot}
    }
    const protectedIds=[...new Set(cards.flatMap(c=>[...c.retired,...c.refs.map(r=>r.source)]))]
    const candidates=matches(cards,q)
    const skip=!manual && !requested(q,candidates)
    if (skip) {
      const out=finish(makeSnap('none',{protectedIds}))
      return raw!==bytes() || !isDesktop(session) ? fail(['source-changed']) : out
    }
    if (candidates.length>1) {
      const out=finish(makeSnap('ambiguous',{protectedIds,candidates:candidates.slice(0,5).map(c=>({id:c.id,name:c.name}))}))
      return raw!==bytes() || !isDesktop(session) ? fail(['source-changed']) : out
    }
    let card=null
    if (candidates.length===1) card=candidates[0]
    else if (current && currentAuthorized && bareContinuation(q)) card=cards.find(c=>c.id===current) || null
    if (!card) {
      const out=finish(makeSnap('none',{protectedIds}))
      return raw!==bytes() || !isDesktop(session) ? fail(['source-changed']) : out
    }
    const fields=materializeRows(card,now)
    if (card.status!=='active' || !fields.length) {
      const retractedWitnesses=[...new Set(card.retired.filter(s=>typeof s==='string' && s.startsWith('ep:')))]
      const out=finish(makeSnap('insufficient',{protectedIds,retractedWitnesses}))
      return raw!==bytes() || !isDesktop(session) ? fail(['source-changed']) : out
    }
    const decisions=currentDecisions(card,session,q,now)
    const rows=orderedSnapshotRows(card,fields,decisions,snapshotOrdinal)
    const retractedWitnesses=[...new Set(card.retired.filter(s=>typeof s==='string' && s.startsWith('ep:')))]
    const currentWitnesses=rows.filter(r=>r.kind==='witness').map(r=>r.evidenceId)
    const hostSnapshot=makeSnap('matched',{
      protectedIds, project:{id:card.id,name:card.name,revision:card.revision}, rows,
      retractedWitnesses, currentWitnesses, match:candidates.length?'alias':'session',
    })
    const out=projectSnapshot(hostSnapshot,{estimate:measure})
    if (out.plan?.status==='unavailable') return out
    const check=validateReceipt(out.receipt,{hostSnapshot,estimate:measure})
    if (!check.ok || !check.verified) return fail(['internal-validation-failed',...check.errors])
    if (typeof opts.beforeRecheck==='function') opts.beforeRecheck()
    let verified=false
    try { verified=verifyProjectSnapshot(hostSnapshot,{session,q,now,raw,card}) } catch { verified=false }
    if (!verified) return fail(['source-changed'])
    return {plan:out.plan,receipt:out.receipt,hostSnapshot}
  } catch (e) {
    return fail([e?.code==='PROJECT_INCOMPLETE'?'catalog-incomplete':'catalog-unavailable'])
  }
}
export function projectHostReceipt(session,query='',limit=1600,estimate=quarterEstimate,opts={}) {
  const result=projectHostProjection(session,query,limit,estimate,opts)
  return result ? result.receipt : null
}

// null means no project catalog: keep the previous desktop behaviour. With a
// catalog, normal recall skips registered documents and project-bound episodes.
export function projectPlan(session,query,limit,estimate,{manual=false,current=null,currentAuthorized=false,now=Date.now(),...rest}={}) {
  const result=projectHostProjection(session,query,limit,estimate,{manual,current,currentAuthorized,now,...rest})
  if (!result || result.legacyNull) return null
  return result.plan
}
