import { home, store, mod } from './isolate.mjs'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync } from 'node:fs'
import { zstdCompressSync } from 'node:zlib'
import { Readable } from 'node:stream'

// Real routes, real archive storage; only the authenticated carrier and event
// service are synthetic. No running profile, credentials or sessions are used.
const root = join(store.ROOT,'archive'), grants = join(root,'grants.json')
mkdirSync(root,{recursive:true})
const grant = (enabled=true,version='v1',from=0) => writeFileSync(grants,JSON.stringify({sources:{
  desktop:{enabled,version,from},other:{enabled:true,version:'never'},
}}))
const held = join(home,'held-index.json')
const fixture = JSON.stringify({version:1,tombstonesExcluded:true,baselineSha256:'a'.repeat(64),rows:[
  {id:'held-only',kind:'episode',eventAt:101,originalScope:'self',reason:'scope-unknown',status:'unclassified'},
]})
// The old diagnostic index accepts unknown origin only; it never restores a body.
const heldFixture=fixture.replace('"originalScope":"self"','"originalScope":"unknown"')
writeFileSync(held,heldFixture)
process.env.MEMORY_BRAIN_HELD_RECOVERY_INDEX=held
process.env.MEMORY_BRAIN_HELD_RECOVERY_SHA256=createHash('sha256').update(heldFixture).digest('hex')
const {registerOrbitRoutes}=await mod('index')
const {openSessionPartition,sessionDirOf}=await mod('orbit/archive-partitions')
const {noteSessionChat}=await mod('orbit/chat-map')
const {sessionHeaderOf}=await mod('orbit/session-origin')
const {withFileLease}=await mod('orbit/file-transaction')
const {classifyArchiveIngress}=await mod('orbit/archive-ingest')
const sessions=new Map(), routes=new Map(), calls=[]
const owner={id:'owner-fixture',principal:{kind:'owner'}},guest={id:'guest-fixture',principal:{kind:'guest'}}
let current=owner, prefix, off, afterRead, flushHook, opened=0, closed=0, peerChecks=0
const turns = (n,start=0) => Array.from({length:n},(_,index)=>{
  const turn=start+index+1
  return [ ['turn/start',{turn}], ['user/message',{role:'user',source:{kind:'user'},content:[{type:'text',text:`project input ${turn}`}]}],
    ['assistant/message',{turn,message:{role:'assistant',content:[{type:'text',text:`project output ${turn}`}]}}],
    ['turn/end',{turn,reason:{kind:'completed'}}] ].map(([type,data],i)=>({type,data,seq:4*(turn-1)+i,time:1000+4*(turn-1)+i}))
}).flat()
function seed(id, events=turns(1), extra={}) {
  const header={id,version:4,createdAt:900,isSeeded:false,agentPreset:'standard',delegationDepth:0,...extra}
  const row={header,events};sessions.set(id,row);return row
}
const db={identity:Symbol('fixture'),async stat(id){
  const row=sessions.get(id); calls.push('stat')
  if(row)return {header:row.header,formatStatus:row.formatStatus??'current',eventCount:row.noCount?undefined:row.events.length}
},async flush(){calls.push('flush');flushHook?.()},async open(id,mode){
  assert.equal(mode,'read');opened++;calls.push('open')
  const row=sessions.get(id)
  return {header:row.header,id,inheritedEventCount:0,access:mode,async read(i,n){
    calls.push('read:'+i); const events=row.events.slice(i,i+n);afterRead?.();return {events}
  },async close(){closed++}}
}}
const ctx={get:k=>k==='sessionPersistence'?db:undefined,effect(fn){off=fn()},waterfall:(_k,_a,_b,next)=>next(),
  webServer:{register(r){prefix=r;return ()=>{prefix=null}}},connection:{admit(){peerChecks++;return {peer:current}},
    fetch:{register(r){assert.ok(!routes.has(r.path));routes.set(r.path,r);return ()=>routes.delete(r.path)}}}}
registerOrbitRoutes(ctx)
const read='desktop-archive?source=desktop', ingest='desktop-archive/ingest'
function post(sessionId, more={}){return {sessionId,source:'desktop',...more}}
async function api(path,status,body,transport='ipc',peer=owner,type='application/json'){
  const url='/api/orbit/'+path, method=body===undefined?'GET':'POST', raw=body===undefined?undefined:JSON.stringify(body)
  const headers={'content-type':type};let response
  if(transport==='ipc'){
    const r=routes.get(url.split('?')[0]);assert.ok(r?.methods.includes(method),url)
    response=await r.fetch(new Request('http://localhost'+url,{method,body:raw,headers}))
  }else{
    const req=Object.assign(Readable.from(raw?[raw]:[]),{url,headers,method})
    const res={headers:{},setHeader(k,v){this.headers[k]=v},end(text){this.body=text}}
    await prefix.handler(req,res,peer);response=new Response(res.body,{status:res.statusCode,headers:res.headers})
  }
  const json=await response.json()
  assert.equal(response.status,status,`${method} ${url} ${transport} ${response.status} ${JSON.stringify(json).slice(0,150)}`)
  assert.equal(response.headers.get('cache-control'),'no-store')
  if(status!==200)assert.doesNotMatch(JSON.stringify(json),/project (input|output)|private-detail|held-only|\.json|[A-Z]:\\/)
  return json
}
assert.equal(prefix.auth,'required')
for(const path of [read,'history/held',ingest])await api(path,403,path===ingest?post('first'):undefined,'web',guest)
for(const transport of ['ipc','web']){
  await api(read,403,undefined,transport);await api(ingest,403,post('first'),transport)
  const r=await api('history/held',200,undefined,transport);assert.equal(r.total,1);assert.doesNotMatch(JSON.stringify(r),/held-only/)
}
writeFileSync(held,heldFixture+' ');await api('history/held',503)
grant();const checks=peerChecks
seed('first',turns(205))
const a=await api(ingest,200,post('first'))
assert.equal(a.archived,400);assert.equal(a.hasMore,true);assert.equal(a.cursor,799)
assert.deepEqual(calls.slice(0,4),['stat','flush','open','read:0'])
const first=await api(read+'&limit=1',200);assert.equal(first.total,400);assert.equal(peerChecks,checks)
const b=await api(ingest,200,post('first'),'web')
assert.equal(b.archived,10);assert.equal(b.hasMore,false);assert.equal(b.cursor,819)
assert.equal((await api(ingest,200,post('first'))).archived,0)
await api(read+'&limit=1&offset=1&version='+first.version,409)
assert.equal((await api(read,200,undefined,'web')).total,410)
assert.equal((await api(read+'&mode=read&id=first:1',200)).item.text,'project input 1')
seed('drain',turns(5));const drain=await api(ingest,200,post('drain',{maxTurns:2,drain:true}))
assert.equal(drain.archived,10);assert.equal(drain.batches,3);assert.equal(drain.hasMore,false)
const wait=seed('wait',turns(1).slice(0,-1));const pending=await api(ingest,200,post('wait',{drain:true}))
assert.equal(pending.waiting,true);assert.equal(pending.hasMore,false);assert.equal(pending.cursor,-1)
wait.events.push(turns(1).at(-1));assert.equal((await api(ingest,200,post('wait'))).archived,2)
const frozen=seed('barrier');flushHook=()=>{frozen.events.push(...turns(1,1));flushHook=null}
assert.equal((await api(ingest,200,post('barrier'))).archived,2,'do not read past durable prefix')
assert.equal((await api(ingest,200,post('barrier'))).archived,2)
const failed=seed('flushless');failed.noCount=true;flushHook=()=>{throw Error('private-detail')}
await api(ingest,503,post('flushless'));assert.equal(openSessionPartition(root,'desktop','flushless').read().cursor,-1)
flushHook=null;assert.equal((await api(ingest,200,post('flushless'))).archived,2)
seed('bound');noteSessionChat('bound','group:123');await api(ingest,403,post('bound'))
seed('fork',turns(1),{origin:'side'});await api(ingest,409,post('fork'))
seed('bridge',turns(1),{agentPreset:'qq-chat'});await api(ingest,409,post('bridge'))
seed('legacy').formatStatus='migration-required';await api(ingest,409,post('legacy'))
const sel=[{type:'agent-preset/selected',data:{agentPreset:'standard'},time:999,seq:0},...turns(1).map(e=>({...e,seq:e.seq+1}))]
seed('fallback',sel,{agentPreset:undefined});assert.equal((await api(ingest,200,post('fallback'))).archived,2)
seed('nonpreset',turns(1),{agentPreset:undefined});await api(ingest,409,post('nonpreset'))
const file=join(sessionDirOf(root,'desktop','held-lock'),'ingest');seed('held-lock')
await withFileLease(file,async()=>{await api(ingest,409,post('held-lock'))});assert.ok(!existsSync(file+'.lock'))
assert.equal((await api(ingest,200,post('held-lock'))).archived,2)
for(const p of [{maxTurns:0},{maxTurns:201},{maxTurns:'2'},{from:42},{drain:'yes'},{sessionId:'../outside'},{cursor:400}])await api(ingest,400,post('first',p))
await api(ingest,415,post('first'),'web',owner,'text/plain');await api('desktop-archive?source=other',403)
await api(ingest,403,post('first',{source:'other'}))
seed('revoke');afterRead=()=>{grant(false);afterRead=null};await api(ingest,403,post('revoke'))
assert.equal(openSessionPartition(root,'desktop','revoke').read().cursor,-1);await api(read,403)
grant(true,'new');afterRead=()=>{current={...owner,id:'another-seat'};afterRead=null}
await api(ingest,403,post('revoke'),'web');current=owner
assert.equal(openSessionPartition(root,'desktop','revoke').read().cursor,-1)
afterRead=()=>{grant(true,'changed-again');afterRead=null};await api(ingest,403,post('revoke'))
assert.equal((await api(ingest,200,post('revoke'))).archived,2)
assert.equal((await api(read+'&mode=read&id=revoke:1',200)).item.text,'project input 1')
noteSessionChat('revoke','private:1');await api(read+'&mode=read&id=revoke:1',404)
// Legacy partitions have no proof of desktop origin. Preserve, do not relabel.
const old=openSessionPartition(root,'desktop','unverified')
await old.append([{seq:0,source:'desktop',committed:true,kind:'host-user',id:'unverified:0',text:'legacy-only',at:1000,speakerRef:'owner',turnDisposition:'ordinary'}],e=>classifyArchiveIngress(e,{source:'desktop',enabled:true,from:0}))
assert.equal(old.read().rows.length,1);await api(read+'&mode=read&id=unverified:0',404)
await api(ingest,503,post('unverified'));assert.equal(old.read().rows.length,1)
// Verify the v4 compressed historical reader via its real directory layout.
const dir=join(home,'sessions','fixture','session-zstd-old');mkdirSync(dir,{recursive:true})
const path=join(dir,'session.v4.jsonl.zstd'),hdr={...seed('zstd-old').header,type:'session'}
writeFileSync(path,zstdCompressSync([hdr,...turns(1)].map(x=>JSON.stringify(x)).join('\n')+'\n'))
assert.equal(sessionHeaderOf('zstd-old')?.preset,'standard')
writeFileSync(path,zstdCompressSync(JSON.stringify({...hdr,origin:'subagent'})+'\n'));assert.equal(sessionHeaderOf('zstd-old'),null)
assert.equal(opened,closed);assert.ok(!readdirSync(root,{recursive:true}).some(name=>/\.(tmp|lock)$/.test(name)))
assert.ok(!existsSync(store.STORE_PATH));await off();assert.equal(routes.size,0);assert.equal(prefix,null)
console.log('PASS archive routes: synthetic prefix + exact Fetch, 400+10, bounded drain, grant/peer changes, durable prefix, held index, v4 zstd, no production profile')
