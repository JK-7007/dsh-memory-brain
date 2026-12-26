import {store,mod,home,baseline} from './isolate.mjs'
import {mkdirSync,readFileSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import assert from 'node:assert/strict'
const {memoryViewer}=await mod('orbit/viewer')
const {visibleTo,scopeOfAtom}=await mod('orbit/scope')
const {noteSessionChat}=await mod('orbit/chat-map')
const trace=await mod('orbit/trace')
const {registerMemoryFeatures,registerOrbitRoutes}=await mod('index')
const {createMemoryCore}=await mod('orbit/memory-core')
const {attachCapture}=await mod('orbit/capture')
const {makeEpisode}=await mod('orbit/capture')
const now=Date.now(), session=(id,agentPreset='standard',more={})=>({id,header:{id,agentPreset,createdAt:now,version:4,isSeeded:false,delegationDepth:0,...more}})
const desk=session('desk-session'), qq=id=>session(id,'qq-chat'), a=qq('a-session'), b=qq('b-session'), p=qq('p-session')
const viewers=[desk,a,b,p], keys=['','group:111','group:222','private:111']
mkdirSync(store.ROOT,{recursive:true})
for(let i=1;i<4;i++)assert.ok(noteSessionChat(viewers[i].id,keys[i]))
const make=(id,i,more={})=>({id,scope:i?'her':'self',chatKey:keys[i],session:viewers[i].id,kind:'episode',createdAt:now-5000,title:`桃花标记${i}`,text:`桃花标记${i}的正文`,raw:`ORIGINAL${i}`,source:{sessionId:viewers[i].id},...more})
const fixtures=viewers.map((v,i)=>make('item-'+i,i))
const unknown=make('unknown',0,{scope:undefined}), bad=make('bad',1,{source:{chatKey:keys[2]}})
writeFileSync(store.STORE_PATH,JSON.stringify({atoms:[...fixtures,unknown,bad],relations:[{from:'item-0',to:'item-1',kind:'reference',weight:0.5}],tombstones:['retired']}))
const get=id=>store.getAtom(id)
const report={qqScope:get('item-1')?.scope,qqSeenByDesktop:visibleTo(get('item-1'),memoryViewer(desk)),unknownQQ:memoryViewer(qq('missing'))?.scope}
const round=(i,turn=1)=>({sessionId:viewers[i].id,scope:i?'her':'self',chatKey:keys[i],turn,at:now})
trace.noteTurnStart(round(0));trace.noteRecall({...round(0),ids:['item-0']})
report.rawKey=trace.readTrace('self').events[0]?.key.includes(desk.id)
if(baseline){
  assert.deepEqual(report,{qqScope:'self',qqSeenByDesktop:true,unknownQQ:'self',rawKey:true})
  console.log('REPRO 015: scope collapse, unmapped QQ reads desktop, trace includes session id',report)
}else{
  assert.equal(report.qqScope,'her');assert.equal(report.qqSeenByDesktop,false);assert.equal(report.unknownQQ,undefined);assert.equal(report.rawKey,false)
  assert.equal(memoryViewer({id:'bad-preset',header:{agentPreset:'unknown'}}),null)
  for (const [i,fields] of [{origin:'subagent'},{origin:'side'},{origin:'rewind'},{parentSession:'p'},{delegationDepth:1},{isSeeded:true},{id:'mismatch'},{id:undefined}].entries()) {
    assert.equal(memoryViewer(session('child'+i,'standard',fields)),null)
  }
  const legacy={id:'ep:obsolete:1',scope:'self',session:'obsolete',chatKey:'',source:{sessionId:'obsolete',inbound:[]}}
  assert.equal(visibleTo(legacy,memoryViewer(desk)),false)
  assert.equal(memoryViewer(qq('obsolete')),null)
  assert.equal(visibleTo(legacy,memoryViewer(desk)),false)
  const switched={...session('switched'),snapshotEvents:()=>[{type:'agent-preset/selected',data:{agentPreset:'qq-chat'}}]}
  assert.equal(memoryViewer(switched),null)
  assert.equal(scopeOfAtom(unknown),null);assert.equal(scopeOfAtom(bad),null)
  assert.equal(visibleTo(get('bad'),memoryViewer(a)),false)
  assert.equal(visibleTo({...fixtures[1],scope:'self'},memoryViewer(desk)),false)
  assert.equal(visibleTo(fixtures[1],{scope:'her',relaxed:true}),false)
  for(let i=0;i<4;i++)for(let j=0;j<4;j++)assert.equal(visibleTo(get('item-'+i),memoryViewer(viewers[j])),i===j)
  const handlers=new Map(),routes=new Map(),cleanup=[];let context,fire
  const ctx={get(){},effect(f){const off=f();if(off)cleanup.push(off);return off},on(k,f){if(k==='session/event')fire=f},tools:{register(t){handlers.set(t.name,t);return ()=>{}}},systemPrompt:{context(c){context=c;return ()=>{}}},webServer:{register(){return ()=>{}}},connection:{fetch:{register(r){routes.set(r.path,r);return ()=>{}}}},waterfall:(_k,_a,_b,f)=>f()}
  const core=createMemoryCore(ctx);registerMemoryFeatures(ctx,core);registerOrbitRoutes(ctx,{core});attachCapture(ctx,core)
  const tool=(s,n,args={})=>handlers.get(n).execute(args,{agent:{session:s}})
  const api=async(route,status=200,body)=>{const url='http://localhost/api/orbit/'+route;const res=await routes.get(new URL(url).pathname).fetch(new Request(url,!body?{}:{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)}));assert.equal(res.status,status,route);return res.json()}
  for(let i=0;i<4;i++){
    const s=viewers[i]; fire(s,{type:'turn/start',time:now,seq:1,data:{turn:2}})
    const recall=await tool(s,'memory_recall',{query:'桃花标记'}), paragraph=context.text({agent:{session:s}})
    for(let j=0;j<4;j++){
      const raw=await tool(s,'memory_read',{id:'item-'+j})
      assert.equal(raw.includes('ORIGINAL'+j),i===j,`${i} reads ${j}`)
      assert.equal(recall.includes('item-'+j),i===j,`${i} recalls ${j}`)
      assert.equal(paragraph.includes('桃花标记'+j),i===j,`${i} injects ${j}`)
    }
  }
  assert.equal(makeEpisode('missing',3,{user:['text'],assistant:['test'],prompts:[]},now,'her'),null)
  assert.doesNotMatch(await tool(qq('missing'),'memory_read',{id:'item-0'}),/ORIGINAL/)
  assert.equal(trace.readTrace('her').events.length,0)
  const receipt=trace.readTrace('her',{chatKey:keys[1]});assert.deepEqual(receipt.events.at(-1).ids,['item-1'])
  assert.doesNotMatch(JSON.stringify(receipt),/group:|a-session/)
  await api('trace?scope=self&chat=group:111',403);await api('graph?scope=her',403)
  await api('node?scope=self&id=item-1',404);await api('node?scope=self&id=unknown',404)
  const graph=await api('graph?scope=self');assert.doesNotMatch(JSON.stringify(graph),/item-[123]|ORIGINAL|unknown|桃花标记[123]/)
  assert.equal(graph.stats.links,0);assert.equal(graph.stats.atoms,1)
  await api('touch?scope=self',400,{id:'item-0',kind:'recall'})
  assert.equal(get('item-0').lastEffectiveUseAt,0)
  const expectedRevision=(await api('node?scope=self&id=item-0')).node.editRevision
  assert.match(expectedRevision,/^[0-9a-f]{32}$/)
  await api('edit?scope=self',409,{id:'item-0',text:'没有版本的旧稿'})
  await api('edit?scope=self',200,{id:'item-0',expectedRevision,title:'修订',text:'修订后的内容'})
  await api('edit?scope=self',409,{id:'item-0',expectedRevision,text:'另一个窗口的旧稿'})
  assert.equal(store.getPersistedAtom('item-0').text,'修订后的内容')
  assert.doesNotMatch(await tool(desk,'memory_read',{id:'item-0'}),/ORIGINAL|桃花标记/)
  assert.doesNotMatch(JSON.stringify(await api('graph?scope=self')),/桃花标记0/)
  assert.ok(store.forgetAtom('item-0'))
  for(const route of ['graph?scope=self','trace?scope=self','core?scope=self&detail=1&trace=1'])assert.doesNotMatch(JSON.stringify(await api(route)),/item-0|修订|ORIGINAL/,route)
  assert.doesNotMatch(context.text({agent:{session:desk}}),/修订|ORIGINAL|桃花/)
  await api('node?scope=self&id=item-0',404)
  assert.ok(store.saveNow({allowIdle:true}));const saved=JSON.parse(readFileSync(store.STORE_PATH))
  assert.equal(saved.atoms.find(x=>x.id==='item-1').scope,'her');assert.notEqual(saved.atoms.find(x=>x.id==='unknown').scope,'self');assert.ok(saved.tombstones.includes('retired'))
  assert.equal(saved.relations.length,1);assert.equal(saved.atoms.length,6)
  assert.deepEqual(saved.relations[0],{from:'item-0',to:'item-1',kind:'reference',weight:0.5})
  const map=join(home,'memory-brain','session-chat.json');writeFileSync(map,'{')
  assert.equal(memoryViewer(a),null);assert.equal(context.text({agent:{session:a}}),'')
  assert.equal(trace.readTrace('her',{chatKey:keys[1]}).events.length,0)
  for(const off of cleanup.reverse())await off();core.dispose()
  console.log('PASS four domains: capture, tools, injection, graph, trace, revisions, corruption, legacy persistence')
}
