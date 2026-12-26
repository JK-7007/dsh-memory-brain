import {store,mod,home,pkg,baseline} from './isolate.mjs'
import assert from 'node:assert/strict'
import {join} from 'node:path'
import {mkdirSync, readFileSync, writeFileSync, existsSync} from 'node:fs'
assert.equal(baseline,false)
assert.equal(JSON.parse(readFileSync(join(pkg,'package.json'))).version,'0.1.9')
const {apply}=await mod('index')
const {digestLine,dayKeyOf}=await mod('orbit/digest')
const {buildDayIndex}=await mod('orbit/event-index')
const {noteSessionChat}=await mod('orbit/chat-map')
const {readTrace}=await mod('orbit/trace')
const {backfill}=await mod('orbit/backfill')
const {getPeopleConfig}=await mod('orbit/people')
const now=Date.now()-5000
const session=(id,preset='standard',extra={})=>({id,header:{id,version:4,createdAt:now,isSeeded:false,agentPreset:preset,...extra}})
const desk=session('desk-01'),qq=session('bridge-01','qq-chat'),arch=session('arch-01')
const lines=(turn,question,answer,reason='completed')=>[
  ['turn/start',{turn}],
  ['user/message',{message:{content:[{type:'text',text:question}],source:{kind:'user'}}}],
  ['assistant/message',{turn,message:{content:[{type:'text',text:answer}]},usage:{inputTokens:126,outputTokens:27}}],
  ['turn/end',{turn,reason:{kind:reason}}],
].map(([type,data],seq)=>({type,data,seq:seq+(turn-1)*4,time:now+seq+turn*100}))
const initial=lines(1,'请记住天文台的参观方案，定下来周六看什么？','天文台最终安排是周六观测双星，带上星图。')
const historic=lines(1,'历史标记：将这次日落观测记录下来。','已将日落观测归为独立的历史条目。')
let closed=0
const db={stat:async id=>({header:session(id,'standard',id==='arch-01'?{}:{origin:'rewind'}).header,eventCount:4}),
  open:async(id,mode)=>{
    assert.equal(mode,'read');assert.equal(id,arch.id)
    return {header:arch.header,inheritedEventCount:0,read:async(i,n)=>({events:historic.slice(i,i+n)}),close:async()=>closed++}
  }}
function harness() {
  const reg=new Map(),routes=new Map(),listeners=new Map(),hooks=new Map(),http=new Map(),off=[]
  const attach=(box,id,val)=>{assert.equal(box.has(id),false);box.set(id,val);return ()=>box.delete(id)}
  const ctx={
    get(name){return {agentPresets:{presetForSession:s=>s.header.agentPreset},sessionPersistence:db}[name]},
    effect(f){const dispose=f();if(dispose)off.push(dispose);return dispose},
    on(k,f){off.push(attach(listeners,k,f))},
    tools:{register:t=>attach(reg,t.name,t)},systemPrompt:{context:t=>attach(hooks,t.name,t)},
    webServer:{register:t=>attach(http,t.path,t)},connection:{fetch:{register:r=>attach(routes,r.path,r)}},
    waterfall:(_k,_a,_b,f)=>f(),
  }
  const api=async(route,status=200,body)=>{
    const url=new URL('http://localhost/api/orbit/'+route)
    const request=new Request(url,body?{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)}:{})
    const response=await routes.get(url.pathname).fetch(request)
    assert.equal(response.status,status,route);assert.equal(response.headers.get('cache-control'),'no-store')
    return response.json()
  }
  const run=(s,events)=>events.forEach(event=>listeners.get('session/event')(s,event))
  const tool=(s,name,args={})=>reg.get(name).execute(args,{agent:{session:s}})
  const close=async()=>{for(const dispose of off.reverse())await dispose();for(const bag of [reg,routes,listeners,hooks,http])assert.equal(bag.size,0)}
  return {ctx,reg,routes,listeners,hooks,http,api,run,tool,close}
}
const file=join(home,'人员 配置.json')
process.env.MEMORY_BRAIN_PEOPLE_FILE=file
writeFileSync(file,JSON.stringify({owners:[{id:'x',scope:'her',name:'星友'}]}))
assert.throws(()=>apply(harness().ctx,{}),/人物/)
assert.equal(globalThis.__dshMemoryBrainOwner,undefined)
writeFileSync(file,JSON.stringify({owners:[{id:'person:local',scope:'self',name:'星友',aliases:['小星']}],bindings:[]}))
mkdirSync(store.ROOT,{recursive:true})
const owner=harness(),secondary=harness()
apply(owner.ctx,{memoryMode:'auto',memoryBudget:1600});apply(secondary.ctx,{})
assert.equal(owner.reg.size,12);assert.equal(secondary.reg.size,12);assert.equal(owner.hooks.size,1)
assert.ok(owner.reg.has('memory_project') && secondary.reg.has('memory_project'))
assert.ok(owner.reg.has('memory_failures') && secondary.reg.has('memory_failures'))
assert.ok(owner.routes.size>=28);assert.equal(secondary.routes.size,0);assert.equal(secondary.listeners.size,0)
assert.equal(owner.http.get('/api/orbit').auth,'required')
const denied={setHeader(){},end(text){this.body=JSON.parse(text)}}
await owner.http.get('/api/orbit').handler({method:'GET',url:'/api/orbit/graph?scope=self'},denied,{principal:{kind:'guest'}})
assert.equal(denied.statusCode,403);assert.equal(denied.body.ok,false)
assert.equal(store.listAtoms().length,0)
assert.equal(existsSync(store.STORE_PATH),false)
assert.ok(noteSessionChat(qq.id,'group:12'))
owner.run(desk,initial)
const ep=store.getAtom('ep:desk-01:1')
assert.equal(ep?.scope,'self');assert.equal(ep.source.originVersion,16)
assert.match(ep.text,/星\[图\]\+\(甲\)回答：/)
const {makeEpisode}=await mod('orbit/capture')
const quoted=makeEpisode('desk-01',55,{user:['【桌面助手】开头的引用仍是用户写的。'],assistant:['按事件角色记录。'],startedAt:now,tools:[]},now,'self')
assert.match(quoted.raw,/^主人说：【桌面助手】/)
assert.match(digestLine(quoted),/主人[：:]/)
assert.match(digestLine(ep),/→ 星\[图\]\+\(甲\)：天文台/)
const idx=buildDayIndex(dayKeyOf(ep.createdAt),{scope:'self',viewer:{scope:'self',chatKey:''}})
assert.match(idx.entries.find(e=>e.source===ep.id)?.gist,/→ 天文台/)
for(const origin of ['subagent','rewind','side'])owner.run(session('derived-'+origin,'standard',{origin}),initial)
owner.run(session('derived-child','standard',{parentSession:desk.id}),initial)
owner.run(session('no-map','qq-chat'),initial)
owner.run(session('aborted'),lines(1,'这轮中断后应忽略','中断后的文本','interrupted'))
assert.equal(store.listAtoms().length,1)
const msg={messageId:'m-1',sender:'观星员',text:'群内蓝星标记，只在这边记住。'}
const prompt='【会话键】group:99\n【本次消息快照】'+JSON.stringify({messages:[msg,msg,{...msg,isSelf:true,messageId:'m-2',text:'聊天背景'}]})
owner.run(qq,lines(1,prompt,'群内已记录该条蓝星消息。'))
const qa=store.getAtom('ep:bridge-01:1')
assert.equal(qa?.chatKey,'group:12');assert.equal(qa.source.inbound.length,1);assert.doesNotMatch(qa.text,/聊天背景|group:99/)
const qqTrace=()=>readTrace('her',{chatKey:'group:12'}).events.at(-1)
assert.equal(qqTrace().repliedAt,0)
writeFileSync(join(store.ROOT,'recall-sent.json'),JSON.stringify({'group:12':now+500}))
assert.equal(qqTrace().repliedAt,now+500)
// The newest desktop round above was interrupted. Never light up that round using a QQ receipt.
const interrupted=await owner.api('core?scope=self&trace=1')
assert.equal(interrupted.round.ended,true);assert.equal(interrupted.round.replied,false)
const next=lines(2,'先前的天文台方案最后怎么定的？','我们定在周六看双星。')
owner.run(desk,next.slice(0,2))
assert.match(await secondary.tool(desk,'memory_person_note',{name:'小星',note:'负责星图校对'}),/星友/)
assert.equal(store.getAtom('person:local').title,'星友')
assert.match(await secondary.tool(desk,'memory_recall',{query:'天文台'}),/天文台/)
owner.run(desk,next.slice(2))
const core=await owner.api('core?scope=self&detail=1&trace=1')
assert.equal(core.version,'0.1.9');assert.equal(core.usage.input,126);assert.equal(core.round.replied,true)
assert.ok(core.trace.ids.includes(ep.id));assert.doesNotMatch(JSON.stringify(core),/bridge-01|蓝星|group:/)
const feed=await owner.api('trace?scope=self&limit=1')
assert.match(feed.events[0].key,/^[a-f0-9]{32}$/);assert.deepEqual(feed.events[0].ids,core.trace.ids)
await owner.api('trace?scope=self&origin=qq',403);await owner.api('graph?scope=self&merge=1',403)
await owner.api('graph?scope=self&chatKey=group:12',403)
assert.ok(store.saveNow({allowIdle:true}))
const before=readFileSync(store.STORE_PATH),hits=store.getAtom(ep.id).uses
for(const offset of [-90,0,31,80,150]){
  const node=(await owner.api('node?scope=self&at='+offset+'&id='+encodeURIComponent(ep.id))).node
  assert.equal(node.level,offset<30?0:offset<80?1:offset<130?2:3);assert.equal(node.raw,'')
  const graph=await owner.api('graph?scope=self&archive=1&at='+offset)
  assert.doesNotMatch(JSON.stringify(graph),/蓝星|group:|bridge-01/)
  assert.equal(graph.displayName,'星[图]+(甲)')
}
assert.equal(store.getAtom(ep.id).uses,hits);assert.deepEqual(readFileSync(store.STORE_PATH),before)
const opts={scope:'self',sessionIds:[arch.id,'arch-derived']}
const dry=await backfill(db,opts)
assert.equal(dry.dryRun,true);assert.equal(dry.results[0].candidates,1);assert.equal(dry.results[1].reason,'not-in-scope')
assert.deepEqual(readFileSync(store.STORE_PATH),before)
const done=await backfill(db,{...opts,apply:true});assert.equal(done.results[0].created,1)
const repeated=await backfill(db,{...opts,apply:true});assert.equal(repeated.results[0].created,0);assert.equal(repeated.results[0].existing,1)
assert.equal(closed,3)
await secondary.close();assert.equal(owner.reg.size,12);await owner.close()
assert.equal(globalThis.__dshMemoryBrainOwner,undefined);assert.equal(getPeopleConfig().owners.length,0)
const reload=harness();apply(reload.ctx,{});assert.equal(reload.reg.size,12);await reload.close()
console.log('PASS integration: apply, 12 tools, secondary preset, owner HTTP, IPC, desktop/QQ turn capture, custom speaker, receipt, read-only preview, backfill, teardown and reload')
