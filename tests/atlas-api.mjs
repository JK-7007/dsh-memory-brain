import {store,mod,home,root,baseline} from './isolate.mjs'
import assert from 'node:assert/strict'
import {mkdirSync,readFileSync,writeFileSync,realpathSync} from 'node:fs'
import {join,dirname} from 'node:path'
import {zstdCompressSync} from 'node:zlib'
import {runInNewContext} from 'node:vm'

// 017 atlas regression. Synthetic records only; isolate owns every runtime path.
assert.equal(baseline,false)
assert.equal(dirname(realpathSync(home)),root)
assert.equal(store.ROOT,join(home,'memory-brain'))
const {apply,dispose}=await mod('index')
const {readTrace}=await mod('orbit/trace')
const traceLib=await mod('orbit/trace')
const {historyPath,recordChatSample}=await mod('orbit/heart-history')
const {DRIVES}=await mod('orbit/heart')
const {headerOrigin}=await mod('orbit/session-origin')
const {modelMemory}=await mod('orbit/model-memory')
const {atlasId,atlasPayload}=await mod('orbit/atlas')
const ENTRY=URL;
const {sessionBinding}=await mod('orbit/chat-map')

const now=Date.now()
const day=86400000
// The end points straddle a clock tick by choosing timestamps away from a boundary.
const longAgo=now-500*day,old=longAgo+2*day,aging=now-100*day
const desktop='private:91001',group='group:92002',privateTwo='private:93003'
const session=(id,preset='standard')=>({id,header:{id,version:4,createdAt:old,isSeeded:false,agentPreset:preset,delegationDepth:0}})
const desk=session('atlas-synthetic-desk')
const qq=(id)=>session(id,'qq-chat')
const mapped=qq('atlas-synthetic-q-a'), otherGroup=qq('atlas-synthetic-q-b'), otherPrivate=qq('atlas-synthetic-q-c')
const unknown=qq('atlas-synthetic-missing'), conflicting=qq('atlas-synthetic-conflict')
const mismatch=session('atlas-synthetic-mismatch')
const stray=session('atlas-synthetic-stray','standard');stray.header.origin='subagent'
const {bindPresetRegistry,runtimeOrigin,originOfSession,confirmOrigin}=await mod('orbit/session-origin')
const {scopeOfSession}=await mod('orbit/scope')
const mapping={
  [mapped.id]:group,
  [otherGroup.id]:'group:92999',
  [otherPrivate.id]:privateTwo,
  // A conflicting session cannot fall back to a different chat or to desktop.
  [conflicting.id]:privateTwo,
  [mismatch.id]:group,
  [stray.id]:privateTwo,
}
const disposers=[bindPresetRegistry({presetForSession:s=>s?.header?.agentPreset})]
const seedSession=s=>{
  const dir=join(home,'sessions','atlas-synthetic',s.id)
  mkdirSync(dir,{recursive:true})
  const rows=[{type:'session',...s.header}, {type:'agent-preset/selected',data:{agentPreset:s.header.agentPreset}}, {type:'turn/start',data:{turn:1}}]
  writeFileSync(join(dir,'session.v4.jsonl.zstd'),zstdCompressSync(Buffer.from(rows.map(x=>JSON.stringify(x)).join('\n')+'\n')))
}
for(const s of [desk,mapped,otherGroup,otherPrivate,unknown,conflicting,mismatch,stray]){
  seedSession(s)
  assert.equal(originOfSession(s.id),s.id===stray.id?null:s.header.agentPreset==='qq-chat'?'qq':'desktop')
  if(s.id!==stray.id) runtimeOrigin(s)
}
assert.equal(runtimeOrigin(stray),null)
const marker=(label)=>`ATLAS-${label}-${now}`
const atom=(id,label,scope,chatKey='',extra={})=>({
  id,kind:'episode',scope,chatKey,session:extra.session??(scope==='self'?desk.id:mapped.id),
  createdAt:now-1000,title:marker(label)+'-title',text:marker(label)+'-正文',raw:marker(label)+'-RAW-NOT-FOR-ATLAS',
  gist:marker(label)+'-gist',impression:marker(label)+'-impression',keywords:[marker(label)+'-keyword'],
  source:{originVersion:16,originScope:scope,chatKey,scope,...(extra.source??{})},pin:'',...extra,
})
const D=atom('atlas-self-live','DESKTOP', 'self', '', {createdAt:now-1000,title:'桌面本体',text:'桌面本体正文：同窗口切换不泄密。', keywords:['桌面本体'],pin:'remains-if-truthy',raw:'DESKTOP-RAW-SESSION-SECRET'})
const G=atom('atlas-qq-live', 'GROUP', 'her',group,{title:'群聊本体',text:'群聊本体正文：只进当前选定群聊。',keywords:['群聊本体'],raw:'GROUP-HIDDEN-RAW'})
const P=atom('atlas-other-private','OTHERPRIVATE','her',privateTwo,{session:otherPrivate.id,title:'别处私聊',text:'别处私聊正文不应出现。',keywords:['别处私聊']})
const H=atom('atlas-other-group','OTHERGROUP','her','group:92999',{session:otherGroup.id,title:'别处群聊',text:'别处群聊正文不应出现。',keywords:['别处群聊']})
const S=atom('atlas-aging','AGING','self','',{createdAt:aging,lastEffectiveUseAt:aging,lastUsedAt:now-1,uses:37,title:'降级标题',text:'降级原文不能外泄',gist:'合成摘要仍在第一档',impression:'降级印象不可见',keywords:['摘要关键词'],raw:'AGING-RAW'})
const SD=atom('atlas-aging-group','AGINGGROUP','her',group,{createdAt:aging,lastEffectiveUseAt:aging,lastUsedAt:now-1,uses:41,gist:'群聊摘要只限群组',title:'群聊降级标题',text:'群聊降级原文不能外泄',keywords:['群聊摘要关键词']})
const O=atom('atlas-archive','ARCHIVED','self','',{createdAt:longAgo,lastEffectiveUseAt:longAgo,lastUsedAt:now,title:'归档标题',text:'归档原文不应出现',keywords:['归档关键词'],pin:'old'})
const OG=atom('atlas-archive-group','ARCHIVEDGROUP','her',group,{createdAt:longAgo,lastEffectiveUseAt:longAgo,title:'群聊归档标题',text:'群聊归档原文不应出现',keywords:['群聊归档关键词'],pin:'old'})
const F=atom('atlas-forgotten','FORGOTTEN','self','',{forgotten:true,title:'手工遗忘标题',text:'手工遗忘原文',pin:'ash'})
const FG=atom('atlas-forgotten-group','FORGOTTENGROUP','her',group,{forgotten:true,title:'群聊遗忘标题',text:'群聊遗忘原文',pin:'ash'})
// Missing, cross-scope, chat mismatch, invalid key, and conflicting provenance stay unreadable.
const MISSING=atom('atlas-no-map','NOMAP','her',group,{session:unknown.id,source:{sessionId:unknown.id,chatKey:group,originVersion:16,originScope:'her'}})
const CROSS=atom('atlas-cross-scope','CROSSSCOPE','self',group)
const WRONG_CHAT=atom('atlas-wrong-chat','WRONGCHAT','her',privateTwo)
const CONFLICT=atom('atlas-source-conflict','SOURCECONFLICT','her',group,{source:{chatKey:privateTwo,originVersion:16,originScope:'her'}})
const INVALID=atom('atlas-invalid-key','INVALIDKEY','her','private:0')
const MIXED=atom('atlas-origin-conflict','ORIGINCONFLICT','her',group,{source:{originScope:'self',originVersion:16}})
const BOUND_CONFLICT=atom('atlas-bound-conflict','BOUNDCONFLICT','her',group,{session:conflicting.id,source:{sessionId:conflicting.id,originVersion:16,originScope:'her'}})
const MISMATCH=atom('atlas-origin-mismatch','ORIGINMISMATCH','her',group,{session:mismatch.id,source:{sessionId:mismatch.id,originVersion:16,originScope:'her'}})
const FOREIGN=atom('atlas-derived','DERIVED','her',group,{session:stray.id,source:{sessionId:stray.id,originVersion:16,originScope:'her'}})
const ORPHAN=atom('atlas-ep-missing:9','ORPHAN','her',group,{session:'',source:{}})
const all=[D,G,P,H,S,SD,O,OG,F,FG,MISSING,CROSS,WRONG_CHAT,CONFLICT,INVALID,MIXED,BOUND_CONFLICT,MISMATCH,FOREIGN,ORPHAN]

mkdirSync(store.ROOT,{recursive:true})
const mapPath=join(store.ROOT,'session-chat.json')
const writeMap=()=>writeFileSync(mapPath,JSON.stringify(mapping))
writeMap()
for(const s of [desk,mapped,otherGroup,otherPrivate]) assert.equal(scopeOfSession(s.id),s.header.agentPreset==='qq-chat'?'her':'self')
// A QQ-origin session under a valid private binding is her, not this selected group.
assert.equal(scopeOfSession(conflicting.id),'her');assert.equal(sessionBinding(conflicting.id),privateTwo)
assert.equal(scopeOfSession(mismatch.id),null);assert.equal(sessionBinding(mismatch.id),group)
assert.equal(scopeOfSession(unknown.id),null,'missing binding fails verified scope')
assert.equal(scopeOfSession(stray.id),null);assert.equal(scopeOfSession('atlas-synthetic-absent'),null)
writeFileSync(store.STORE_PATH,JSON.stringify({atoms:all,relations:[{from:D.id,to:G.id,kind:'reference',weight:1}],tombstones:['atlas-retired']}))
assert.deepEqual(store.listAtoms().map(a=>a.id).sort(),all.map(a=>a.id).sort(),'the legitimate fixture rows all load')

function harness(){
  const reg=new Map(),routes=new Map(),listeners=new Map(),hooks=new Map(),http=new Map(),off=[]
  let closed=0,httpAdmit=null
  const attach=(box,id,val)=>{assert.equal(box.has(id),false);box.set(id,val);return ()=>box.delete(id)}
  const ctx={
    get(name){return {agentPresets:{presetForSession:s=>s?.header?.agentPreset}}[name]},
    connection:{admit:req=>httpAdmit?.(req),fetch:{register:r=>attach(routes,r.path,r)}},
    webServer:{register:t=>attach(http,t.path,t)},
    effect(f){const dispose=f();if(dispose)off.push(dispose);return dispose},
    on(k,f){off.push(attach(listeners,k,f))},
    tools:{register:t=>attach(reg,t.name,t)},systemPrompt:{context:t=>attach(hooks,t.name,t)},
    waterfall:(_k,_req,_res,f)=>f(),
  }
  const run=(s,events)=>events.forEach(e=>listeners.get('session/event')(s,e))
  const tool=(s,name,args={})=>reg.get(name).execute(args,{agent:{session:s}})
  const close=async()=>{for(const d of off.reverse())await d();for(const bag of [reg,routes,listeners,hooks,http])assert.equal(bag.size,0);closed++}
  return {ctx,reg,routes,listeners,hooks,http,run,tool,close,closed:()=>closed,httpAdmit(fn){httpAdmit=fn}}
}

let h
function start(config){
  assert.equal(h,undefined,'dispose previous owner before a new configuration')
  h=harness();apply(h.ctx,config)
}
async function stop(){assert.ok(h);await h.close();dispose();h=undefined;assert.equal(globalThis.__dshMemoryBrainOwner,undefined)}
async function fetchAtlas(query,{route='atlas',method='GET',rawMode}={}){
  const full='/api/orbit/'+route+(query===''?'':'?'.concat(query))
  const target=new URL(full,'http://127.0.0.1:54641').href
  const reg=h.routes.get('/api/orbit/'+route)
  assert.ok(reg,`exact same-origin fetch route /api/orbit/${route}`)
  let response
  if (rawMode==='prefix'||rawMode==='non-owner'||rawMode==='traversal') {
    const res={headers:{},setHeader(k,v){this.headers[k.toLowerCase()]=v},end(text){this.body=text}}
    const req={method,url:full,headers:{}}
    const peer={principal:{kind:'owner'}}
    h.httpAdmit(r=>r===req?{peer}:null)
    if (rawMode==='traversal') assert.equal(h.http.get('/api/orbit').auth,'required')
    await h.http.get('/api/orbit').handler(req,res,rawMode==='non-owner'?null:peer)
    response=new Response(res.body,{status:res.statusCode,headers:res.headers})
  } else {
    // The shared Fetch channel authenticates the owner before invoking this route.
    response=await reg.fetch(new Request(target,{method,headers:{'content-type':'application/json'}}))
  }
  const body=await response.text()
  if (rawMode!=='prefix'&&rawMode!=='non-owner') assert.equal(response.headers.get('cache-control'),'no-store',full)
  return {status:response.status,body,json:body?JSON.parse(body):null,route:reg}
}
const view=(v,trace=false)=>'view='+v+(trace?'&trace=1':'')
async function ok(q,expected,extra={}){
  const r=await fetchAtlas(q,extra);assert.equal(r.status,200,`${q}: ${r.body}`)
  assert.equal(r.json.ok,true);assert.equal(r.json.version,'0.1.9');assert.equal(r.json.mode,expected.mode)
  assert.match(r.json.generation,/^[a-f0-9]{32}$/)
  assert.match(r.json.contentStamp,/^[a-f0-9]{32}$/)
  assert.equal(r.json.view,expected.view);assert.equal(r.json.name,expected.name)
  assert.ok(Number.isFinite(r.json.now)&&Math.abs(r.json.now-Date.now())<60000)
  if (expected.trace) {
    assert.deepEqual(Object.keys(r.json).sort(),['contentStamp','events','generation','mode','name','now','ok','version','view'].sort(),'trace exports no rows/samples/archiveCount');assert.ok(Array.isArray(r.json.events));checkEvents(r.json,expected.events??r.json.events)
  } else {
    const scopeFields=expected.view==='qq'?['sampleScope']:[]
    if(expected.view==='qq')assert.equal(r.json.sampleScope,'chat-session-v1')
    assert.deepEqual(Object.keys(r.json).sort(),['archiveCount','contentStamp','events','failureCount','generation','mode','name','now','ok','rows','samples','version','view',...scopeFields].sort());checkEvents(r.json,r.json.events)
    assert.equal(r.json.failureCount,0,'no failures are synthesized from chat text')
    assert.ok(Array.isArray(r.json.rows)&&Array.isArray(r.json.events)&&Array.isArray(r.json.samples))
    assert.equal(typeof r.json.archiveCount,'number');assert.ok(Number.isSafeInteger(r.json.archiveCount)&&r.json.archiveCount>=0)
  }
  return r.json
}
async function denied(q,status){
  const r=await fetchAtlas(q);assert.equal(r.status,status,`${q}: ${r.body}`);assert.equal(r.json?.ok,false,`${q}: structured failure`)
  assert.equal(Object.hasOwn(r.json,'rows'),false);assert.equal(Object.hasOwn(r.json,'events'),false)
  return r.json
}
const byId=(payload,id)=>payload.rows.find(x=>x.id===atlasId(id))
const has=(payload,x)=>payload.rows.some(y=>y.id===atlasId(x.id)||y.title.includes(x.title)||y.text.includes(x.title)||y.keywords.some(k=>k.includes(x.title)))
function checkRows(payload,expectedIds){
  assert.deepEqual(payload.rows.map(x=>x.id).sort(),expectedIds.slice().sort(),'only live records in this partition')
  for(const row of payload.rows){
    assert.deepEqual(Object.keys(row).sort(),['anchorAt','createdAt','id','keywords','kind','level','pin','text','title','zone'].sort())
    assert.match(row.id,/^[0-9a-f]{32}$/);assert.equal(typeof row.kind,'string');assert.equal(typeof row.title,'string');assert.equal(typeof row.text,'string')
    assert.ok(Number.isFinite(row.createdAt)&&Number.isFinite(row.anchorAt))
    assert.ok(['core','safe','dissipating'].includes(row.zone));assert.ok([0,1,2,3].includes(row.level))
    assert.equal(typeof row.pin,'boolean');assert.ok(Array.isArray(row.keywords)&&row.keywords.every(k=>typeof k==='string'))
    assert.doesNotMatch(JSON.stringify(row),/ATLAS-|RAW-NOT-FOR-ATLAS|HIDDEN-RAW|-RAW(?:-|$)|-impression/i)
  }
}
function checkEvents(payload,expected){
  for(const entry of payload.events){
    assert.deepEqual(Object.keys(entry).sort(),['at','ids','key','turn'].sort())
    assert.equal(typeof entry.key,'string');assert.ok(entry.key.length>=16);assert.doesNotMatch(entry.key,/atlas-synthetic|private:|group:/)
    assert.ok(Number.isFinite(entry.at)&&Number.isInteger(entry.turn)&&Array.isArray(entry.ids)&&entry.ids.every(i=>typeof i==='string'))
  }
  assert.deepEqual(payload.events,expected)
}
function checkDrives(payload){
  for(const sample of payload.samples){
    assert.deepEqual(Object.keys(sample).sort(),['at','drives'].sort());assert.ok(Number.isFinite(sample.at))
    assert.deepEqual(Object.keys(sample.drives).sort(),DRIVES.slice().sort())
    for(const n of Object.values(sample.drives)) assert.ok(typeof n==='number'&&Number.isFinite(n))
  }
}
// Synthetic numeric-only samples per logical heart, with distinctive first and last readings.
const sampleRows={
  self:[[now-6*day,{attachment:11,intimacy:12,joy:13,curiosity:14,social:15,duty:16,reflection:17,stress:18,fatigue:19}],
        [now-17*day,{attachment:21,intimacy:22,joy:23,curiosity:24,social:25,duty:26,reflection:27,stress:28,fatigue:29}]],
  her:[[now-4*day,{attachment:31,intimacy:32,joy:33,curiosity:34,social:35,duty:36,reflection:37,stress:38,fatigue:39}],
       [now-5*day,{attachment:41,intimacy:42,joy:43,curiosity:44,social:45,duty:46,reflection:47,stress:48,fatigue:49}],
       [now-19*day,{attachment:51,intimacy:52,joy:53,curiosity:54,social:55,duty:56,reflection:57,stress:58,fatigue:59}]],
}
for(const scope of ['self','her']) for(const [at,drives] of sampleRows[scope])
  writeFileSync(historyPath(scope),JSON.stringify({at,mode:'calm',blame:0,drives,secret:'HEART-SCOPE-ONLY '+scope})+'\n',{flag:'a'})
function samplesBelong(payload,scope,noRows){
  checkDrives(payload)
  if (noRows) {assert.equal(payload.samples.length,0);return}
  if (scope==='her') {
    assert.deepEqual(payload.samples,has(payload,G)?[groupHeart]:has(payload,P)?[privateHeart]:[], 'only explicitly partitioned samples')
    return
  }
  assert.ok(payload.samples.length,'desktop history remains available')
  const allowed=new Set(sampleRows[scope].map(([at,drives])=>JSON.stringify({at,drives})))
  for(const s of payload.samples) assert.ok(allowed.has(JSON.stringify({at:s.at,drives:s.drives})),'heart sample must match '+scope)
  for(const [at] of sampleRows[scope==='self'?'her':'self']) assert.ok(!payload.samples.some(s=>s.at===at),'opposite heart leaked')
}
function newTrace(){
  return readTrace('self',{limit:1,origin:'desktop'}).events.at(-1)
}
const ids=payload=>payload.rows.map(row=>row.id)
const rid=id=>atlasId(id)
const visibleIds=(rawIds)=>rawIds.filter(id=>id!==MISSING.id).map(rid)
const traceOf=(scope,opts)=>readTrace(scope,{limit:1000,...opts}).events.map(({key,at,turn,ids})=>({key,at,turn,ids:visibleIds(ids)}))
const saved=()=>Buffer.from(JSON.stringify({atoms:all,relations:[{from:D.id,to:G.id,kind:'reference',weight:1}],tombstones:['atlas-retired']}))

// 1) Default desktop mode: even Config.atlasChatKey=group must not grant QQ.
const {SINGLE_IDENTITY}=await mod('orbit/scope')
start({atlasChatKey:group,atlasQQName:'不该展示的群名'})
assert.ok(h.routes.has('/api/orbit/atlas'),'exact Fetch route must coexist with prefix')
const D_EXPECT={mode:'desktop',view:'desktop',name:SINGLE_IDENTITY}
for(const rawMode of [undefined,'prefix']){
  const r=await ok('view=desktop',D_EXPECT,{rawMode})
  checkRows(r,[rid(D.id),rid(S.id)]);checkEvents(r,[]);checkDrives(r);samplesBelong(r,'self')
  assert.equal(r.archiveCount,1)
  assert.equal(byId(r,D.id).pin,true);assert.equal(byId(r,S.id).pin,false)
  assert.equal(byId(r,S.id).level,2,'100-day S is degraded to keyword view')
  assert.equal(byId(r,S.id).zone,'dissipating');assert.deepEqual(byId(r,S.id).keywords,[])
  assert.equal(byId(r,S.id).text,'摘要关键词');assert.equal(byId(r,S.id).title,'')
  assert.equal(byId(r,S.id).anchorAt,aging,'retrieval does not move the lifecycle anchor')
}
assert.equal(byId(await ok('view=desktop',D_EXPECT),S.id).zone,'dissipating')
for(const suffix of ['','&trace=1']) {
  const req={url:'/api/orbit/atlas?view=desktop'+suffix,method:'GET',headers:{}}
  const peer={principal:{kind:'owner'}},res={setHeader(){},end(value){this.body=value}}
  let admits=0
  h.httpAdmit(r=>r===req && ++admits===1 ? {peer} : null)
  await h.http.get('/api/orbit').handler(req,res,peer)
  assert.equal(admits,2); assert.equal(res.statusCode,403);assert.deepEqual(JSON.parse(res.body),{ok:false,error:'owner required'})
  for(const [opts,status] of [[{signal:AbortSignal.abort()},403],[{headers:{'x-memory-generation':'0'.repeat(32)}},409]]){
    const response=await h.routes.get('/api/orbit/atlas').fetch(new Request('http://localhost'+req.url,opts))
    assert.equal(response.status,status);assert.doesNotMatch(await response.text(),/rows|samples|events|generation|ATLAS-/)
  }
}
await denied('view=qq',403)
await denied('view=qq&trace=1',403)
await denied('view=desktop&scope=her&view=qq',400)
for(const rawMode of ['non-owner']) {
  for(const q of ['view=desktop','view=qq','view=desktop&trace=1','view=bad']) {
    const r=await fetchAtlas(q,{rawMode});assert.ok([403,404].includes(r.status),`${rawMode} ${q} status ${r.status}`)
    assert.equal(Object.hasOwn(r.json??{},'rows'),false);assert.ok(!r.body.includes('ATLAS-'))
  }
}
const legacy=await fetchAtlas('scope=her','');assert.ok([400,403].includes(legacy.status));assert.equal(Object.hasOwn(legacy.json??{},'rows'),false)
const legacyDesktop=await fetchAtlas('scope=self','trace');assert.ok([200,400].includes(legacyDesktop.status))
assert.ok(!JSON.stringify(legacyDesktop.json).includes('ATLAS-'))
for(const q of ['','view=','view=her','view=unknown','view=desktop&view=desktop','view=desktop&trace=1&trace=0','view=desktop&trace=true','view=desktop&trace=2','view=desktop&trace=','view=desktop&x=1','view=desktop&chatKey='+group,'view=desktop&chat=private:123','view=desktop&scope=her','view=desktop&origin=qq','view=desktop&merge=1','view=desktop&trace=1&extra=1'])
  await denied(q,400)
for(const method of ['POST','PUT','PATCH','DELETE','HEAD']) {
  const r=await fetchAtlas('view=desktop',{method});assert.equal(r.status,405,`${method} must be 405 (${r.status})`)
  assert.equal(r.json?.ok,false);assert.equal(Object.hasOwn(r.json??{},'rows'),false)
}
assert.deepEqual(readFileSync(store.STORE_PATH),saved())
await stop()

// Config atlasSettings receives raw values in Node and descriptors in the host.
const {atlasSettings}=await mod('orbit/atlas')
assert.deepEqual(atlasSettings(),{mode:'desktop',chatKey:'',desktopName:SINGLE_IDENTITY,qqName:'聊天助手'})
assert.deepEqual({...atlasSettings({atlasMode:'desktop',atlasChatKey:group})},{mode:'desktop',chatKey:group,desktopName:SINGLE_IDENTITY,qqName:'聊天助手'})
assert.deepEqual({...atlasSettings({atlasMode:'dual',atlasChatKey:'private:123',atlasDesktopName:'  本机  ',atlasQQName:'  搭档  '})},{mode:'dual',chatKey:'private:123',desktopName:'本机',qqName:'搭档'})
assert.deepEqual({...atlasSettings({atlasMode:{get:()=> 'dual'},atlasChatKey:{get:()=>group},atlasDesktopName:{get:()=>'自定'},atlasQQName:{get:()=>'对端'}})},
  {mode:'dual',chatKey:group,desktopName:'自定',qqName:'对端'})

// 2) Desktop with invalid binding values still defaults its own name; QQ remains closed.
for(const badKey of ['', 'private:0', 'group:never', 'private:123:extra']){
  start({atlasChatKey:badKey})
  const deskBody=await ok('view=desktop',{mode:'desktop',view:'desktop',name:SINGLE_IDENTITY})
  checkRows(deskBody,[rid(D.id),rid(S.id)])
  await denied('view=qq',403)
  await stop()
}
// Empty custom names fall back independently; dual defaults are neutral display names.
const QQ_DEFAULT='聊天助手', DESK_DEFAULT='桌面助手'
for(const [atlasDesktopName,atlasQQName,shownDesktop,shownQQ] of [
  ['', '', DESK_DEFAULT,QQ_DEFAULT],
  ['%名称<script>', '__QQ_name__','%名称<script>','__QQ_name__'],
  ['桌面','QQ旁白','桌面','QQ旁白'],
  ['   ','   ','桌面助手','聊天助手'],
  [null,undefined,'桌面助手','聊天助手'],
  ['a\u0000b\nc','\u0000', 'a b c','聊天助手'],
]){
  start({atlasMode:'dual',atlasChatKey:group,atlasDesktopName,atlasQQName})
  assert.equal((await ok('view=desktop',{mode:'dual',view:'desktop',name:shownDesktop})).name,shownDesktop)
  assert.equal((await ok('view=qq',{mode:'dual',view:'qq',name:shownQQ})).name,shownQQ)
  checkRows(await ok('view=desktop',{mode:'dual',view:'desktop',name:shownDesktop}),[rid(D.id),rid(S.id)])
  await stop()
}

// 3) Explicit dual: desktop reads only desktop; QQ reads only the configured group.
start({atlasMode:'dual',atlasChatKey:group,atlasDesktopName:'我这一端',atlasQQName:'她那一端'})
assert.deepEqual((await ok('view=qq',{mode:'dual',view:'qq',name:'她那一端'})).samples,[], 'ignore unpartitioned history')
const groupHeart={at:now-120000,drives:Object.fromEntries(DRIVES.map(k=>[k,61]))}
const privateHeart={at:now-130000,drives:Object.fromEntries(DRIVES.map(k=>[k,73]))}
for(const s of [desk,unknown,mismatch,stray]) assert.equal(recordChatSample(s,groupHeart,groupHeart.at),false)
assert.equal(recordChatSample(mapped,groupHeart,groupHeart.at),true)
assert.equal(recordChatSample(mapped,groupHeart,groupHeart.at+1),false)
assert.equal(recordChatSample(otherPrivate,privateHeart,privateHeart.at),true)
const d=await ok('view=desktop',{mode:'dual',view:'desktop',name:'我这一端'})
const g=await ok('view=qq',{mode:'dual',view:'qq',name:'她那一端'})
checkRows(d,[rid(D.id),rid(S.id)]);checkRows(g,[rid(G.id),rid(SD.id)]);samplesBelong(d,'self');samplesBelong(g,'her')
assert.equal(d.archiveCount,1);assert.equal(g.archiveCount,1)
const ga=byId(g,SD.id);assert.equal(ga.level,2);assert.equal(ga.zone,'dissipating');assert.deepEqual(ga.keywords,[]);assert.equal(ga.text,'群聊摘要关键词');assert.equal(ga.title,'');assert.equal(ga.anchorAt,aging);assert.equal(byId(g,G.id).pin,false)
for(const hidden of [G,P,H,SD,OG,FG,MISSING,CROSS,WRONG_CHAT,CONFLICT,INVALID,MIXED,BOUND_CONFLICT,FOREIGN,ORPHAN]) assert.equal(has(d,hidden),false,'desktop crossed '+hidden.id)
for(const hidden of [D,P,H,S,O,F,MISSING,CROSS,WRONG_CHAT,CONFLICT,INVALID,MIXED,BOUND_CONFLICT,FOREIGN,ORPHAN]) assert.equal(has(g,hidden),false,'configured group crossed '+hidden.id)
for(const hidden of [O,OG,F,FG,FOREIGN,MISSING]) {assert.doesNotMatch(JSON.stringify(d),new RegExp(hidden.title));assert.doesNotMatch(JSON.stringify(g),new RegExp(hidden.title))}
for(const secret of ['DESKTOP-RAW-SESSION-SECRET','GROUP-HIDDEN-RAW','RAWSECRET','HEART-SCOPE-ONLY','chatKey','sessionId','atlas-synthetic','"raw"','modelMemory'])
  assert.ok(!JSON.stringify(d).includes(secret)&&!JSON.stringify(g).includes(secret),'public payload leaked '+secret)
assert.equal(d.atlasChatKey,undefined);assert.equal(g.chat,undefined)
const pre=()=>JSON.stringify({events:readTrace('self',{origin:'desktop'}).events,her:readTrace('her',{chatKey:group}).events})
const before=pre()
const rounds=[{sid:desk.id,scope:'self',chatKey:'',turn:101,at:now-4000,id:D.id},
  {sid:desk.id,scope:'self',chatKey:'',turn:102,at:now-3000,id:F.id},
  {sid:desk.id,scope:'self',chatKey:'',turn:103,at:now-2000,id:O.id},
  {sid:mapped.id,scope:'her',chatKey:group,turn:201,at:now-1000,id:G.id},
  {sid:mapped.id,scope:'her',chatKey:group,turn:202,at:now-500,id:SD.id},
  {sid:otherGroup.id,scope:'her',chatKey:'group:92999',turn:203,at:now-400,id:H.id},
  {sid:unknown.id,scope:'her',chatKey:group,turn:204,at:now-300,id:MISSING.id},
  {sid:mapped.id,scope:'her',chatKey:group,turn:205,at:now-200,id:P.id},
  {sid:desk.id,scope:'her',chatKey:group,turn:206,at:now-100,id:G.id}]
for(const round of rounds){
  if(round.turn===206) continue // matched desktop sid cannot spoof an opposite-origin trace record
  if(round.id===F.id) {assert.equal(traceLib.noteRecall({sessionId:round.sid,scope:round.scope,chatKey:round.chatKey,turn:round.turn,at:round.at,ids:[round.id]}),null);continue}
  if(round.id===O.id) {assert.equal(traceLib.noteRecall({sessionId:round.sid,scope:round.scope,chatKey:round.chatKey,turn:round.turn,at:round.at,ids:[round.id]}),null);continue}
  if([MISSING.id,P.id].includes(round.id)) {assert.equal(traceLib.noteRecall({sessionId:round.sid,scope:round.scope,chatKey:round.chatKey,turn:round.turn,at:round.at,ids:[round.id]}),null);continue}
  assert.ok(traceLib.noteRecall({sessionId:round.sid,scope:round.scope,chatKey:round.chatKey,turn:round.turn,at:round.at,ids:[round.id]})?.key,'seed real readTrace state '+round.turn)
}
for(const round of [{sid:mapped.id,scope:'self',chatKey:'',turn:207,at:now-80,id:D.id},{sid:desk.id,scope:'her',chatKey:'',turn:208,at:now-60,id:G.id}])
  assert.equal(traceLib.noteRecall({sessionId:round.sid,scope:round.scope,chatKey:round.chatKey,turn:round.turn,at:round.at,ids:[round.id]}),null)
const td=await ok('view=desktop&trace=1',{mode:'dual',view:'desktop',name:'我这一端',trace:true})
const tg=await ok('view=qq&trace=1',{mode:'dual',view:'qq',name:'她那一端',trace:true})
checkEvents(td,traceOf('self',{origin:'desktop'}));checkEvents(tg,traceOf('her',{chatKey:group,origin:'qq'}))
assert.equal(tg.generation,g.generation);assert.equal(td.generation,d.generation);assert.notEqual(d.generation,g.generation)
assert.ok(tg.events.some(e=>e.ids.includes(rid(G.id))),'configured group event visible')
for(const forbidden of [MISSING.id,P.id,H.id,F.id,O.id]) {
  assert.equal(td.events.some(e=>e.ids.includes(rid(forbidden))),false,'desktop trace leaked '+forbidden)
}
for(const forbidden of [MISSING.id,P.id,H.id,D.id,F.id,O.id]) {
  assert.equal(tg.events.some(e=>e.ids.includes(rid(forbidden))),false,'QQ trace leaked '+forbidden)
}
assert.equal(td.events.some(e=>e.ids.includes(rid(SD.id))),false)
const rowsD=await ok('view=desktop',{mode:'dual',view:'desktop',name:'我这一端'})
const rowsG=await ok('view=qq',{mode:'dual',view:'qq',name:'她那一端'})
const afterReads=pre()
checkEvents(rowsD,traceOf('self',{origin:'desktop'}));checkEvents(rowsG,traceOf('her',{chatKey:group,origin:'qq'}))
for(const e of rowsD.events) assert.ok(e.ids.every(id=>ids(rowsD).includes(id)))
for(const e of rowsG.events) assert.ok(e.ids.every(id=>ids(rowsG).includes(id)))
assert.deepEqual(ids(rowsD),[rid(D.id),rid(S.id)].sort());assert.deepEqual(ids(rowsG),[rid(G.id),rid(SD.id)].sort())
for(const r of [d,g,td,tg]){
  for(const id of ['atlas-synthetic-desk','atlas-synthetic-q-a','atlas-synthetic-q-b','atlas-synthetic-q-c','atlas-synthetic-missing','atlas-synthetic-conflict',group,privateTwo])
    assert.ok(!JSON.stringify(r).includes(id),'response leaks session/chat identifier '+id)
  assert.equal(Object.hasOwn(r,'chatKey'),false);assert.equal(Object.hasOwn(r,'scope'),false)
}
assert.equal(pre(),afterReads,'atlas reads have no trace mutation')
for(const path of ['/api/orbit/graph?scope=her','/api/orbit/trace?scope=her&chat='+group,'/api/orbit/node?scope=self&id='+G.id,'/api/orbit/core?scope=her','/api/orbit/graph?scope=self&merge=1','/api/orbit/trace?scope=self&origin=qq']){
  const q=path.slice('/api/orbit/'.length)
  const legacyRoute=q.split('?')[0]
  const legacyPath='/api/orbit/'+legacyRoute
  const reg=h.routes.get(legacyPath)
  assert.ok(reg,`legacy route is registered: ${legacyPath}`)
  const request=new Request(new URL('/api/orbit/'+q,'http://127.0.0.1:54641'))
  const r0=await reg.fetch(request)
  const r={status:r0.status,body:await r0.text()}
  if(r===null) continue // legacy routes are optional in this atlas-only fixture
  assert.ok([403,404].includes(r.status),'legacy routes stay closed for QQ/cross-mode query '+path+' got '+r.status+' '+r.body)
  assert.ok(!['ATLAS-',group,privateTwo].some(secret=>r.body.includes(secret)),'legacy route leaked '+path)
}
assert.equal((await h.tool(mapped,'memory_recall',{query:'别处私聊'})).includes(P.text),false)
assert.equal((await h.tool(otherPrivate,'memory_recall',{query:'别处私聊',scope:'her'})).includes(H.title),false)
await stop()

// 4) A chosen private chat works independently from other private chats and groups, and survives restart.
start({atlasMode:'dual',atlasChatKey:privateTwo})
const p=await ok('view=qq',{mode:'dual',view:'qq',name:QQ_DEFAULT})
checkRows(p,[rid(P.id)]);checkEvents(p,[]);samplesBelong(p,'her')
assert.equal(has(p,G),false);assert.equal(has(p,D),false);assert.equal(has(p,SD),false)
await stop()
start({atlasMode:'dual',atlasChatKey:group})
const g2=await ok('view=qq',{mode:'dual',view:'qq',name:QQ_DEFAULT})
assert.notEqual(p.generation,g2.generation,'same display name must not reuse another chat snapshot')
checkRows(g2,[rid(G.id),rid(SD.id)]);samplesBelong(g2,'her')
assert.equal(has(g2,P),false);assert.equal(has(g2,H),false)
await stop()

// 5) Unbound configured keys return 409; well-formed keys without matching mapped rows yield an empty view.
start({atlasMode:'dual',atlasChatKey:group})
for(const [key, kind] of [[privateTwo,'rows'],['private:123456','empty'],['private:0123','409'],['private:0','409'],['group:0','409'],['group:abc','409'],['group:123456789012345678901','409'],['','409'],[group,'rows']]){
  await stop();start({atlasMode:'dual',atlasChatKey:key})
  if(kind==='rows'){assert.ok((await ok('view=qq',{mode:'dual',view:'qq',name:QQ_DEFAULT})).rows.length>0)}
  else if(kind==='empty'){const e=await ok('view=qq',{mode:'dual',view:'qq',name:QQ_DEFAULT});checkRows(e,[]);assert.deepEqual(e.samples,[]);checkEvents(e,[])}
  else {
    const e=await denied('view=qq',409);assert.equal(e.error,'atlasChatUnbound')
  }
  assert.equal((await ok('view=desktop',{mode:'dual',view:'desktop',name:DESK_DEFAULT})).rows.length,2,'invalid key never hurts own desktop')
}
await stop()

// 6) Empty map drops QQ without hurting desktop self; malformed JSON fails closed
// at the shared baseline gate. Restoring the valid mapping recovers both views.
for(const breakMap of [null,false]){
  start({atlasMode:'dual',atlasChatKey:group})
  const happy=await ok('view=qq',{mode:'dual',view:'qq',name:QQ_DEFAULT});checkRows(happy,[rid(G.id),rid(SD.id)])
  const priorMap=readFileSync(mapPath)
  writeFileSync(mapPath,breakMap===null?'{}':'{')
  assert.equal(store.getAtom(G.id).scope,'her','raw fixture still exists')
  assert.equal(modelMemory(store.getAtom(G.id),Date.now()).text,G.text,'model projection alone is not authorization')
  const closed=await ok('view=qq',{mode:'dual',view:'qq',name:QQ_DEFAULT})
  checkRows(closed,[]);checkEvents(closed,[]);samplesBelong(closed,'her',true);assert.equal(closed.archiveCount,0)
  assert.doesNotMatch(JSON.stringify(closed),/群聊本体|摘要关键词|ATLAS-|私聊|heart-history/)
  const tclosed=await ok('view=qq&trace=1',{mode:'dual',view:'qq',name:QQ_DEFAULT,trace:true});assert.deepEqual(tclosed.events,[])
  const dc=await ok('view=desktop',{mode:'dual',view:'desktop',name:DESK_DEFAULT})
  assert.equal(dc.mode,'dual');assert.equal(dc.view,'desktop')
  if (breakMap===null) {
    checkRows(dc,[rid(D.id),rid(S.id)]);samplesBelong(dc,'self');checkEvents(dc,traceOf('self',{origin:'desktop'}))
  } else {
    checkRows(dc,[]);checkEvents(dc,[]);samplesBelong(dc,'self');assert.equal(dc.samples.some(s=>s.at===sampleRows.self[0][0]),true,'self nine-drive heart is independent of session map');assert.equal(dc.archiveCount,0)
    assert.doesNotMatch(JSON.stringify(dc),/桌面本体|摘要关键词|ATLAS-|heart-history/)
  }
  writeFileSync(mapPath,priorMap)
  checkRows(await ok('view=qq',{mode:'dual',view:'qq',name:QQ_DEFAULT}),[rid(G.id),rid(SD.id)])
  const dr=await ok('view=desktop',{mode:'dual',view:'desktop',name:DESK_DEFAULT})
  checkRows(dr,[rid(D.id),rid(S.id)]);samplesBelong(dr,'self');checkEvents(dr,traceOf('self',{origin:'desktop'}))
  assert.equal(readFileSync(store.STORE_PATH).equals(saved()),true)
  await stop()
}

// 7) Same memory ID can never be silently substituted from another owner or chat; stale map target is ignored.
start({atlasMode:'dual',atlasChatKey:group})
const healthy=await ok('view=qq',{mode:'dual',view:'qq',name:QQ_DEFAULT})
writeFileSync(mapPath,JSON.stringify({...mapping,[mapped.id]:privateTwo,[otherPrivate.id]:group}))
const swapped=await ok('view=qq',{mode:'dual',view:'qq',name:QQ_DEFAULT})
assert.notEqual(swapped.generation,healthy.generation,'live map change invalidates previous view')
const ledger=h.routes.get('/api/orbit/failures')
const guarded=stamp=>ledger.fetch(new Request('http://localhost/api/orbit/failures?view=qq',{headers:{'x-memory-generation':stamp}}))
const stale=await guarded(healthy.generation);assert.equal(stale.status,409);assert.deepEqual(await stale.json(),{ok:false,code:'viewChanged'})
const fresh=await guarded(swapped.generation);assert.equal(fresh.status,200);assert.equal((await fresh.json()).generation,swapped.generation)
assert.equal(has(swapped,G),false,'a row from privateTwo must not be served under the group view')
assert.equal(has(swapped,P),false,'privateTwo binding cannot inject its own row into selected group')
assert.deepEqual(ids(swapped),[],'atom.chatKey and live binding must both match the selected group')
assert.deepEqual(swapped.samples,[],'no new or old chat samples after reassignment')
const sd=await ok('view=desktop',{mode:'dual',view:'desktop',name:DESK_DEFAULT});checkRows(sd,[rid(D.id),rid(S.id)])
writeFileSync(mapPath,JSON.stringify(mapping))
assert.equal((await ok('view=qq',{mode:'dual',view:'qq',name:QQ_DEFAULT})).rows.length,2)
await stop()

// 8) Pin is the raw truthy bit, independently of text projection or use count; text output is modelMemory-equivalent.
start({atlasMode:'dual',atlasChatKey:group,atlasDesktopName:'',atlasQQName:''})
const liveD=await ok('view=desktop',{mode:'dual',view:'desktop',name:DESK_DEFAULT})
const pinned=byId(liveD,D.id);assert.equal(pinned.pin,true);assert.deepEqual(pinned.keywords,['桌面本体'])
assert.equal(pinned.text,modelMemory(store.getAtom(D.id),liveD.now).text)
assert.equal(pinned.zone,'safe');assert.equal(pinned.level,0)
const liveG=await ok('view=qq',{mode:'dual',view:'qq',name:QQ_DEFAULT})
assert.equal(byId(liveG,G.id).pin,false);assert.equal(byId(liveG,SD.id).pin,false)
assert.equal(byId(liveG,G.id).text,modelMemory(store.getAtom(G.id),liveG.now).text)
// 9) Same viewer, different projection: checks must cover even untraced results.
const config=atlasSettings({atlasMode:'dual',atlasChatKey:group})
const readAt=(view,trace=false,when=now+10000)=>{
  const r=atlasPayload(config,view,{trace,now:when})
  assert.equal(r.status,200)
  return r.body
}
const beforeD=readAt('desktop'), beforeG=readAt('qq')
assert.equal(beforeD.contentStamp,readAt('desktop',true,now+20000).contentStamp)
assert.equal(beforeG.contentStamp,readAt('qq',true).contentStamp)
assert.notEqual(beforeG.contentStamp,beforeD.contentStamp)
assert.ok(store.updateAtom(P.id,{text:'另一端的修订'}));assert.ok(store.saveNow())
assert.equal(beforeD.contentStamp,readAt('desktop',true).contentStamp)
assert.equal(beforeG.contentStamp,readAt('qq',true).contentStamp)
const freshId='atlas-no-hit'
assert.ok(store.insertAtom(atom(freshId,'LOCAL','self')));assert.ok(store.saveNow())
const inserted=readAt('desktop')
assert.notEqual(inserted.contentStamp,beforeD.contentStamp)
assert.ok(!inserted.events.some(e=>e.ids.includes(rid(freshId))))
assert.ok(store.updateAtom(freshId,{text:'从来没有命中过的详情'}));assert.ok(store.saveNow())
const changed=readAt('desktop',true)
assert.equal(changed.generation,beforeD.generation)
assert.notEqual(changed.contentStamp,inserted.contentStamp)
assert.equal(changed.contentStamp,readAt('desktop').contentStamp)
assert.ok(!JSON.stringify(changed).includes('从来没有命中过的详情'))
const older=readAt('desktop',true,now+100*day)
assert.notEqual(older.contentStamp,changed.contentStamp)
assert.equal(older.contentStamp,readAt('desktop',false,now+100*day).contentStamp)
assert.ok(store.forgetAtom(freshId));assert.ok(store.saveNow())
assert.equal(readAt('desktop',true).contentStamp,beforeD.contentStamp)
assert.ok(store.forgetAtom(G.id));assert.ok(store.saveNow())
const emptyG=readAt('qq',true)
assert.equal(emptyG.generation,beforeG.generation)
assert.notEqual(emptyG.contentStamp,beforeG.contentStamp)
assert.equal(emptyG.contentStamp,readAt('qq').contentStamp)
assert.ok(!emptyG.events.some(e=>e.ids.includes(rid(G.id))))
assert.equal(readAt('desktop',true).contentStamp,beforeD.contentStamp)

// 10) A locator is not a permission. Read the current full projection again
// and require an exact edit revision, separately from the atlas snapshot.
const graphWatch=async()=>{
  const r=await fetchAtlas('scope=self&watch=1',{route:'graph'})
  assert.equal(r.status,200)
  assert.deepEqual(Object.keys(r.json).sort(),['ok','scope','watch'])
  assert.ok(r.json.watch.length>0 && r.json.watch.every(tag=>/^[a-f0-9]{32}$/.test(tag)))
  return r.json.watch
}
const atEntry=readAt('desktop')
const sourceQuery=(id,s=atEntry)=>'scope=self&locate='+atlasId(id)+'&generation='+s.generation+'&contentStamp='+s.contentStamp
const target=await fetchAtlas(sourceQuery(D.id),{route:'node'})
assert.equal(target.status,200)
assert.deepEqual(Object.keys(target.json).sort(),['editRevision','id','ok'])
assert.equal(target.json.id,D.id)
for(const id of [G.id,P.id,H.id,O.id,S.id,F.id,freshId])assert.equal((await fetchAtlas(sourceQuery(id),{route:'node'})).status,404)
for(const extra of ['&at=0','&preview=1','&scope=self','&id='+D.id,'&view=qq'])assert.equal((await fetchAtlas(sourceQuery(D.id)+extra,{route:'node'})).status,400)
const getDetail=(q='')=>fetchAtlas('scope=self&id='+D.id+q,{route:'node'})
const rev=target.json.editRevision
assert.equal((await getDetail('&revision='+rev)).json.node.editRevision,rev)
assert.equal((await getDetail('&at=0')).json.node.editRevision,undefined)
const oldWatch=await graphWatch()
const oldNode=(await getDetail()).json.node
assert.ok(oldWatch.includes(oldNode.watchTag))
assert.equal(oldNode.raw,D.raw)
const forecast=(await fetchAtlas('scope=self&at=34&watch=1',{route:'graph'})).json
const future=(await getDetail('&at=34')).json.node
assert.equal(future.level,1);assert.equal(future.raw,'')
assert.notEqual(future.watchTag,oldNode.watchTag)
assert.ok(forecast.watch.includes(oldNode.watchTag) && forecast.watch.includes(future.watchTag))
assert.ok(store.touchAtom(D.id));assert.ok(store.saveNow())
assert.deepEqual(await graphWatch(),oldWatch)
assert.equal((await getDetail()).json.node.editRevision,rev)
const submitted={id:D.id,expectedRevision:rev,text:'经核对的修改',title:'核对稿'}
const sendEdit=async body=>{
  const r=await h.routes.get('/api/orbit/edit').fetch(new Request('http://localhost/api/orbit/edit?scope=self',{
    method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)}))
  return {status:r.status,...await r.json()}
}
const busy=store.withStoreFileLock(store.STORE_PATH+'.lock',()=>store.commitEditIfCurrent(D.id,{text:'不该进入队列'},()=>true))
assert.deepEqual(busy,{ok:false,error:'busy'})
assert.equal(store.saveNow(),false)
assert.equal(store.getAtom(D.id).text,D.text)
assert.equal((await sendEdit({...submitted,text:'文'.repeat(4001)})).status,400)
const won=await sendEdit(submitted)
assert.equal(won.status,200);assert.equal(won.ok,true);assert.notEqual(won.node.editRevision,rev)
assert.equal(store.getPersistedAtom(D.id).text,submitted.text)
assert.equal((await getDetail('&revision='+rev)).status,409)
assert.notDeepEqual(await graphWatch(),oldWatch)
assert.equal((await fetchAtlas(sourceQuery(D.id),{route:'node'})).status,409)
assert.equal((await sendEdit({...submitted,text:'冲突稿'})).status,409)
assert.equal(store.getPersistedAtom(D.id).text,submitted.text)
assert.equal((await getDetail()).json.node.raw,'')
assert.equal(store.commitEditIfCurrent(D.id,{text:'撤回后不得覆盖'},()=>false).error,'conflict')
assert.equal(store.saveNow(),false);assert.equal(store.getAtom(D.id).text,submitted.text)

// Exercise isolated predicates against actual graph+detail responses. No DOM,
// component factories, UI mocks or network are involved in this test.
{
const cjs=readFileSync(join(root,'dsh-memory-brain/lib/client.js'),'utf8')
const a=cjs.indexOf('function validManagerWatch('), b=cjs.indexOf('function ManagerGate(',a)
assert.ok(a>0&&b>a)
const pure=runInNewContext(cjs.slice(a,b)+'\n'+cjs.split('\n').find(x=>x.startsWith('function validGeneration('))+
  '\n;({managerAccepts,managerCanKeep,managerOwnSave,recordChanges,recordLocator,recordSourceText,sourceLabel})',{mcText:k=>k},{timeout:1000})
const scene=(tags,...rows)=>({watch:new Set(tags),atomById:new Map(rows.map(r=>[r.id,r]))})
const currentWatch=await graphWatch(), currentNode=(await getDetail()).json.node
const s1=scene(oldWatch,oldNode),s2=scene(currentWatch,currentNode)
const receipt={before:oldNode.watchTag,after:currentNode.watchTag}
assert.ok(pure.managerOwnSave(oldWatch,currentWatch,receipt))
for(const r of [null,{}, {before:receipt.after,after:receipt.before}])assert.equal(pure.managerOwnSave(oldWatch,currentWatch,r),false)
assert.equal(pure.managerOwnSave([...oldWatch,'a'.repeat(32)],currentWatch,receipt),false)
assert.equal(pure.managerAccepts(null,oldNode,D.id),false)
assert.equal(pure.managerAccepts(s1,oldNode,D.id),true)
assert.equal(pure.managerAccepts(s2,currentNode,D.id),true)
for (const [snapshot,row] of [[s1,currentNode],[s2,oldNode],[scene(currentWatch),oldNode],
  [s2,{...currentNode,scope:'her'}],[s2,{...currentNode,watchTag:undefined}],[scene(forecast.watch,future),oldNode]]) {
  assert.equal(pure.managerAccepts(snapshot,row,D.id),false)
}
assert.match(cjs,/if \(!open \|\| !scopedScene\) return[\s\S]{0,1200}\/node\?scope=/)
assert.match(cjs,/expected\.tags = data\.watch/)
assert.doesNotMatch(cjs,/drawerScene/)
assert.equal(pure.recordSourceText(oldNode,false),D.raw)
for(const n of [currentNode,future,{...oldNode,scope:'her'},{...oldNode,forgotten:true},{...oldNode,editedAt:123}]) assert.equal(pure.recordSourceText(n,false),'')
assert.equal(pure.recordSourceText(oldNode,true),'')
assert.equal(pure.sourceLabel({full:true,sourceKind:'raw'}),'留存原话')
assert.equal(pure.sourceLabel({full:true,sourceKind:'edited'}),'recordEdited')
assert.equal(pure.sourceLabel({full:true}),'recordBody')
assert.equal(pure.sourceLabel({full:false,level:1}),'摘要')
const weight=atom('atlas-weight-only','WEIGHT','self')
const promise=atom('atlas-promise','PROMISE','self','',{kind:'promise',what:'保留原约定'})
for(const row of [weight,promise])assert.ok(store.insertAtom(row))
assert.ok(store.saveNow())
const readNode=async id=>(await fetchAtlas('scope=self&id='+id,{route:'node'})).json.node
const pre=await readNode(weight.id), w1=await graphWatch()
assert.equal(pure.managerCanKeep(currentWatch,w1),true)
assert.equal((await sendEdit({id:weight.id,expectedRevision:pre.editRevision,text:pre.text})).error,'unchanged')
const change=pure.recordChanges(pre,{...pre,importance:.71})
assert.deepEqual({...change},{importance:.71})
const weighted=await sendEdit({id:weight.id,expectedRevision:pre.editRevision,text:pre.text,title:pre.title,...change})
assert.equal(weighted.status,200);assert.equal(weighted.node.raw,weight.raw);assert.equal(weighted.node.editedAt,0)
assert.equal(weighted.node.importance,.71);assert.deepEqual(weighted.node.keywords,pre.keywords)
assert.notEqual(weighted.node.editRevision,pre.editRevision)
assert.equal((await sendEdit({id:weight.id,expectedRevision:pre.editRevision,text:'旧内容'})).status,409)
assert.equal(pure.managerCanKeep(w1,await graphWatch()),false)
assert.equal((await readNode(promise.id)).editRevision,undefined)
assert.equal(pure.recordLocator(readAt('desktop'),{kind:'promise',sourceId:atlasId(promise.id),rawLevel:0},0),null)
assert.equal((await fetchAtlas(sourceQuery(promise.id,readAt('desktop')),{route:'node'})).status,404)
assert.equal((await sendEdit({id:promise.id,expectedRevision:rev,title:'另一份不一致的标题'})).error,'promise editor required')
assert.equal(store.getPersistedAtom(promise.id).what,promise.what)
assert.equal(store.getPersistedAtom(promise.id).title,promise.title)
assert.equal(store.saveNow(),false)
}
await stop()

console.log('PASS atlas-api: desktop/dual config reader, exact Fetch + prefix, owner gates, projection/degradation, trace partition, samples, bad map/config isolation; synthetic only')
