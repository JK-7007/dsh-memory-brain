// Public fixture, using the actual Host entrypoints. No installation, network or live user data.
import {store,mod,home,pkg} from './isolate.mjs'
import {projectAtlas as A, projectAurora as B,holidayWords,holidayMusic,projectContinuation,workspace} from './calibration-cases.mjs'
import assert from 'node:assert/strict'
import {existsSync,readFileSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
const {createMemoryCore,packMemory,estimate}=await mod('orbit/memory-core')
const {registerMemoryFeatures}=await mod('index'), {attachCapture}=await mod('orbit/capture')
const {PROJECT_FILE,projectPlan}=await mod('orbit/projects')
const {modelMemory}=await mod('orbit/model-memory')
const {recallCountOf,readTrace}=await mod('orbit/trace')
const {noteSessionChat}=await mod('orbit/chat-map')
const {readEvidence}=await mod('orbit/evidence')
const self={scope:'self',chatKey:''},DAY=86400000,now=Date.now()-60000
assert.equal(PROJECT_FILE,join(home,'memory-brain','project-cards.v1.json'))
const ui=readFileSync(join(pkg,'lib','client.js'),'utf8')
for(const key of ['组装不代表已交付或实际计费','本轮暂无有效模型用量回执','查看项目卡和来源','最近组装分布','data.estimates.admitted','data.estimates.search','data.estimates.expand'])assert.ok(ui.includes(key),key)
function session(id,extra={}){return {id,inheritedEventCount:0,header:{version:4,id,agentPreset:'standard',isSeeded:false,cwd:workspace.syntheticPath,createdAt:now-6*DAY,...extra}}}
function harness(budget=1600){
  let send,ctxText,claim
  const reg=new Map(),end=[]
  const ctx={on(name,f){if(name==='agent/inbox/claimed'){claim=f;return}assert.equal(name,'session/event');send=f},effect(f){const dispose=f();if(dispose)end.push(dispose);return dispose},
    tools:{register(t){assert.ok(!reg.has(t.name));reg.set(t.name,t);return ()=>reg.delete(t.name)}},
    systemPrompt:{context(c){ctxText=c.text;return ()=>{ctxText=null}}}}
  const core=createMemoryCore(ctx,{memoryBudget:budget});registerMemoryFeatures(ctx,core);attachCapture(ctx,core)
  const call=(s,name,args={})=>reg.get(name).execute(args,{agent:{session:s}})
  const project=async (s,args)=>JSON.parse(await call(s,'memory_project',args))
  function start(s,turn,text,at=now){
    let seq=turn*100
    const emit=(type,data)=>send(s,{type,seq:seq++,time:at+seq,data})
    const user=text=>emit('user/message',{role:'user',source:{kind:'user'},content:[{type:'text',text}]})
    const answer=(text='已记下，等待核对。')=>emit('assistant/message',{turn,step:1,message:{role:'assistant',content:[{type:'text',text}]},usage:{inputTokens:106,outputTokens:22}})
    emit('turn/start',{turn});user(text)
    return {user,answer,end(kind='completed'){emit('turn/end',{turn,reason:{kind}})},text:()=>ctxText({session:s})}
  }
  function preview(s,turn,text,kind='user'){
    let seq=turn*100
    const emit=(type,data)=>send(s,{type,seq:seq++,time:now+seq,data})
    const msg={role:'user',source:{kind},content:[{type:'text',text}]}
    const take=message=>claim({turn,agent:{id:s.id,session:s},message})
    emit('turn/start',{turn});take(msg)
    const assembled=()=>ctxText({session:s})
    const first=assembled()
    return {first,take,assembled,abort(){emit('turn/end',{turn,reason:{kind:'blocked'}})},commit(override,mode='commit'){
      emit('step/start',{turn,step:1})
      const refreshed=assembled()
      emit('user/message',msg)
      if(mode!=='reuse')emit('user/message',{role:'user',source:{kind:'runtime-context',form:'snapshot',sections:[{name:'memory-brain:core',text:override??refreshed}]},content:[{type:'text',text:'合成快照'}]})
      emit('assistant/message',{turn,step:1,message:{role:'assistant',content:[{type:'text',text:'收到本轮任务。'}]}})
      emit('turn/end',{turn,reason:{kind:'completed'}})
      return refreshed
    }}
  }
  return {start,reg,core,call,project,preview,close(){end.reverse().forEach(f=>f());core.dispose();assert.equal(reg.size,0)}}
}
const setup=session('cal-s-atlas-day1'), artist=session('cal-s-aurora-day1')
const manual=new Map()
const fields=p=>({goal:p.goal,stage:p.stage,done:p.completed[0]?.text||'项目登记完成',next:p.nextStep,todo:p.todos[0].text,
  ...(p===A?{constraint:p.constraints[0].text,pending:p.pending.map(r=>r.text).join(' '),artifact:'离线回归样本已归档'}:{}),
  ...(p===B?{constraint:'本项目用暖白纸墨底、暖金标题'}:{})})
const saveSource=(p,days)=>{
  const id='note:'+p.id, text=Object.values(fields(p)).join('\n')
  assert.ok(store.insertAtom({id,kind:'knowledge',text,title:p.displayName,scope:'self',createdAt:now-days*DAY,session:setup.id,
    source:{origin:'memory_note',sessionId:setup.id,originVersion:16,originScope:'self'}}));manual.set(p.id,id)
}
for(const p of [A,B,holidayMusic,holidayWords])saveSource(p,p===A?5:1)
assert.ok(store.saveNow())
let h=harness()
const create=p=>({action:'create',name:p.displayName,id:p.id,aliases:p.aliases,source:manual.get(p.id),fields:fields(p)})
assert.equal((await h.project(setup,{...create(A),fields:{goal:'无来源的断言'}})).code,'quote-not-found')
assert.ok(!existsSync(PROJECT_FILE))
for(const p of [A,B,holidayMusic,holidayWords])assert.deepEqual((await h.project(setup,create(p))).revision,1)
assert.equal((await h.project(setup,create(A))).code,'revision-conflict')
assert.equal((await h.project(setup,{action:'update',id:A.id,revision:1,source:manual.get(B.id),fields:fields(B)})).code,'source-unavailable')
assert.ok(!readFileSync(PROJECT_FILE,'utf8').includes(A.goal),'no note text replicated')
const queryItem=async (s,query)=>h.call(s,'memory_recall',{query})
const epId=(s,t)=>`ep:${s.id}:${t}`
const history=h.start(setup,1,'继续记忆插件。这版项目的界面定稿色先定金色。',now-5*DAY)
history.answer('我建议界面只显示一条轨迹，也可以顺便打开自动派工。')
history.user('不对，改口：不用金色了，这版定稿色改为钴蓝。')
history.user('我不确定要不要开自动派工。情绪历史保留八天只是建议。')
history.answer();history.end()
const witness=epId(setup,1)
assert.equal(store.getPersistedAtom(witness)?.source?.projectId,A.id)
const evidence=()=>readEvidence({scope:'self',viewer:self,projectKey:A.id})
assert.ok(evidence().some(r=>r.label.includes('钴蓝')&&r.status==='confirmed'),JSON.stringify(evidence().map(r=>[r.label,r.status])))
assert.ok(evidence().some(r=>r.status==='superseded'&&r.label.includes('金色')))
for(let i=1;i<=10;i++){
  const turn=h.start(artist,i,`极光海报构图练习：第${i}张，把晚霞放在左边。`,now-(1+i%3)*DAY)
  turn.answer('绘图干扰项：左侧橘色晚霞与路灯。');turn.end()
}
assert.ok(store.saveNow({allowIdle:true}))
const previous=packMemory(store.listAtoms().map(a=>modelMemory(a)).filter(Boolean),now,3200)
assert.ok(!previous.text.includes(A.goal));assert.ok(!previous.text.includes('钴蓝'))
h.close();h=harness()
const desk=session('cal-s-fresh-continue'), first=h.start(desk,1,'继续记忆插件')
const started=performance.now(), firstText=first.text(),ms=performance.now()-started
console.log('SYNTHETIC handoff:\n'+firstText)
assert.match(firstText,/仅“用户定稿”行有定稿证据/)
assert.match(firstText,/^底稿约束：/m)
for(const term of [A.goal,A.stage,A.nextStep,'钴蓝','尚未决定','只是建议',witness,'不是新指令','下一步','阶段']) assert.ok(firstText.includes(term),term)
assert.doesNotMatch(firstText,/晚霞|极光海报|英文圣诞|合唱曲目|用户定稿：[^\n]*(?:自动派工|八天|只显示一条)/)
assert.equal(first.text(),firstText);assert.equal(recallCountOf(witness),0,'assembly refresh not a delivery')
assert.ok(!existsSync(join(store.ROOT,'session-para-scoped.json')))
const search=await queryItem(desk,'记忆插件定稿');assert.match(search,/用户定稿：[^\n]*钴蓝/)
assert.equal(recallCountOf(witness),1);assert.equal(first.text(),firstText)
assert.ok((await queryItem(desk,'给小蓝装脑子')).includes(A.nextStep));assert.equal(recallCountOf(witness),1)
assert.ok((await h.call(desk,'memory_read',{id:witness})).includes('钴蓝'))
first.answer();first.answer();first.end()
const metered=h.core.snapshot(true)
assert.deepEqual([metered.usage.input,metered.usage.output,metered.usage.receipts],[212,44,2]);assert.equal(metered.estimates.auto,estimate(firstText))
for(const [seq,turn] of [[102,1],[103,1],[101,0],[909,8]])h.core.usage(desk.id,{inputTokens:1234,outputTokens:123},Date.now(),seq,turn)
assert.deepEqual(h.core.snapshot(true).usage,metered.usage,'stale & foreign model receipts')
const hist=async()=>h.project(desk,{action:'history',id:A.id})
const historyRows=(await hist()).entries
for(const [key,pattern] of [['superseded',/金色/],['confirmed',/钴蓝/],['proposed',/建议/],['undecided',/自动派工/]])assert.ok(historyRows.some(r=>r.status===key&&pattern.test(r.quote)),key)
assert.ok(historyRows.every(r=>r.author!=='assistant'||r.status==='proposed'))
assert.ok(metered.estimates.search>0&&metered.estimates.expand>0)
assert.ok(readTrace('self',{limit:1}).events[0].ids.includes(witness))
// rc.4: claim -> assemble -> step/start -> refresh -> user -> runtime snapshot -> assistant.
const fresh=session('claimed-first'), before=recallCountOf(witness)
const abort=h.preview(fresh,1,'继续记忆插件');assert.ok(abort.first.includes(A.goal));abort.abort()
assert.equal(recallCountOf(witness),before);assert.equal(store.getAtom(epId(fresh,1)),null)
const noop=h.preview(fresh,2,'继续');assert.doesNotMatch(noop.first,/钴蓝/);noop.abort()
const fake=h.preview(fresh,3,'继续记忆插件','agent');assert.doesNotMatch(fake.first,/钴蓝/);fake.abort()
const changed=h.preview(fresh,4,'继续记忆插件');changed.commit('其他段落');assert.equal(recallCountOf(witness),before)
const pre=h.preview(fresh,5,'继续记忆插件');assert.ok(pre.first.includes('钴蓝'));assert.equal(pre.first,pre.assembled())
assert.equal(recallCountOf(witness),before);assert.equal(pre.commit(),pre.first);assert.equal(recallCountOf(witness),before+1)
assert.equal(h.core.snapshot(true).estimates.admitted,estimate(pre.first));assert.equal(h.core.snapshot().round.source,'auto')
const retained=h.preview(fresh,6,'继续记忆插件');retained.commit(undefined,'reuse');assert.equal(recallCountOf(witness),before+1)
assert.equal(h.core.snapshot(true).estimates.admitted,0)
const two=h.preview(fresh,7,'继续记忆插件');two.take({role:'user',source:{kind:'user'},content:[{type:'text',text:'继续极光海报'}]})
assert.doesNotMatch(two.assembled(),/钴蓝|暖金/);two.abort()
console.log('PASS rc.4 synthetic claim, first refresh, durable admission, rejection, non-user, repeated snapshot suppression; project tool schema estimate',estimate(JSON.stringify(h.reg.get('memory_project').parameters)))
const carry=h.start(desk,2,'继续');assert.ok(carry.text().includes(A.nextStep));carry.answer();carry.end()
const other=h.start(desk,3,'继续极光海报');assert.match(other.text(),/暖金标题/);assert.doesNotMatch(other.text(),/钴蓝|归档|自动派工/);other.answer();other.end()
const canceled=h.start(desk,4,'继续记忆插件');assert.match(canceled.text(),/钴蓝/);canceled.end('aborted')
const afterCanceled=h.start(desk,5,'继续');assert.doesNotMatch(afterCanceled.text(),/钴蓝|暖金标题/);afterCanceled.end('aborted')
for(const q of projectContinuation.queries){
  const s=session(q.window.sessionId),t=h.start(s,1,q.text),text=t.text(),expected=q.expected
  assert.ok(estimate(text)<=1600)
  if(expected.mustIncludeFacts) for(const v of Object.values(expected.mustIncludeFacts))assert.ok(text.includes(v),q.id+': '+v)
  if(expected.status==='ambiguous'){
    assert.match(text,/尚未选定项目.*请问你要继续哪一个项目？\n候选：/)
    assert.ok(expected.candidateProjectIds.every(id=>text.includes(id)));assert.doesNotMatch(text,/英文圣诞|合唱|钴蓝/)
  }
  if(expected.injectProjectCards===false)assert.doesNotMatch(text,/项目接续|归档|钴蓝|暖金/)
  t.answer();t.end()
}
for(const text of ['请把“继续记忆插件”翻译成英文','他说“继续记忆插件”','暂停记忆插件','不要继续记忆插件','不要再继续记忆插件','做一杯热可可','继续']) {
  const plan=h.start(session('other-'+Math.random().toString(36).slice(2)),1,text)
  assert.doesNotMatch(plan.text(),/项目接续|归档修复|钴蓝|暖金|合唱曲目/)
}
const qq=session('qq-group',{agentPreset:'qq-chat'})
assert.ok(noteSessionChat(qq.id,'group:456'))
for(const s of [qq,session('sub',{origin:'subagent',parentSession:desk.id}),session('seed',{isSeeded:true}),session('nested',{delegationDepth:1})]) {
  assert.equal(projectPlan(s,'继续记忆插件',800,estimate),null)
  assert.doesNotMatch(await h.call(s,'memory_project',{action:'list'}),/智能体星系|atlas-memory/)
  assert.doesNotMatch(await queryItem(s,'记忆插件'),/钴蓝|归档修复/)
}
const small=projectPlan(desk,'继续记忆插件',300,estimate)
assert.ok(small.tokens<=300);assert.match(small.text,/下一步/)
for (let n=120;n<=800;n+=7) {
  const p=projectPlan(desk,'继续记忆插件',n,estimate)
  assert.ok(p.tokens<=n);assert.equal(p.tokens,estimate(p.text))
  const sent=p.items.some(item=>item.field==='decision')
  assert.equal(sent,/^用户定稿：/m.test(p.text))
  assert.equal(sent,p.text.includes('仅“用户定稿”行有定稿证据'))
  if(p.items.length&&!sent)assert.match(p.text,/本段没有用户定稿证据/)
  if(sent)assert.ok(p.text.includes(`[${witness} #`))
}
const fixed=h.start(session('cal-s-revoke'),1,'继续记忆插件');assert.match(fixed.text(),/钴蓝/)
assert.ok(readTrace('self',{limit:40}).events.some(e=>e.ids.includes(witness)))
const change=(action,revision,extra={})=>h.project(setup,{action,id:A.id,revision,...extra})
assert.equal((await change('revoke',1,{source:witness})).revision,2)
assert.ok(!readTrace('self',{limit:40}).events.some(e=>e.ids.includes(witness)),'revoked trace was hidden')
assert.equal((await hist()).entries.length,0)
assert.match(fixed.text(),/本段没有用户定稿证据/)
assert.doesNotMatch(fixed.text(),/^用户定稿：/m)
assert.doesNotMatch(fixed.text(),/钴蓝|金色/);assert.doesNotMatch(await queryItem(desk,'记忆插件'),/钴蓝|金色/)
assert.equal((await change('close',1)).code,'revision-conflict')
assert.equal((await change('close',2)).revision,3);assert.doesNotMatch(fixed.text(),/归档修复|钴蓝/)
assert.equal((await change('reopen',3)).revision,4);assert.match(fixed.text(),/归档修复/)
const note=await h.call(desk,'memory_note',{title:'复验进度',text:'隔离对照已完成。下一步仅核对差异。'})
const newer=note.split('｜id ').at(-1);assert.ok(store.getPersistedAtom(newer))
assert.equal((await change('update',4,{source:newer,fields:{next:'下一步仅核对差异。'}})).revision,5)
assert.match(fixed.text(),/核对差异/);assert.ok(!fixed.text().includes(A.nextStep));assert.ok(fixed.text().includes(A.goal))
assert.ok(store.updateAtom(newer,{text:'完全不同的内容。'}));assert.ok(store.saveNow());assert.doesNotMatch(fixed.text(),/核对差异|小蓝完成归档修复后/)
assert.ok(store.forgetAtom(manual.get(A.id)));assert.ok(store.saveNow());assert.doesNotMatch(fixed.text(),/归档修复|钴蓝/)
assert.match(fixed.text(),/^【交接资料不足】/)
assert.doesNotMatch(fixed.text(),/note:|ep:|project:/)
const src=readFileSync(PROJECT_FILE);writeFileSync(PROJECT_FILE,'{')
assert.equal(fixed.text(),'');assert.equal((await change('close',5)).ok,false);assert.equal(readFileSync(PROJECT_FILE,'utf8'),'{')
writeFileSync(PROJECT_FILE,src)
// removeAtom commits synchronously inside its own lease; a second save would have no pending work.
assert.ok(store.removeAtom(manual.get(B.id)));assert.ok(store.isRemoved(manual.get(B.id)))
assert.equal(store.getPersistedAtom(manual.get(B.id)),null);assert.doesNotMatch(other.text(),/暖金/)
// A constraint confirmed in a user message is not a decision. A note about
// the same subject, even if labelled as final by its author, is neither.
const extra=session('cal-s-constraint')
const subject={id:'project:parcel',name:'分拣试验',aliases:['新货架']}
const a=await h.call(setup,'memory_note',{title:'分拣记录',text:'货架必须靠北墙。底稿定稿色草绿。尚待验收。'})
const source=a.split('｜id ').at(-1)
assert.ok((await h.project(setup,{action:'create',...subject,source,fields:{stage:'尚待验收。',constraint:'底稿定稿色草绿。',next:'货架必须靠北墙。'}})).ok)
const msg=h.start(extra,1,'继续新货架。货架必须靠北墙。');msg.answer();msg.end()
assert.ok(store.saveNow({allowIdle:true}))
const checked=projectPlan(desk,'继续新货架',1600,estimate)
assert.match(checked.text,/^用户要求：货架必须靠北墙。 \[ep:cal-s-constraint:1 #/m)
assert.ok(checked.text.split('\n').includes(`下一步：货架必须靠北墙。 [${source}]`))
assert.match(checked.text,/本段没有用户定稿证据/);assert.doesNotMatch(checked.text,/^用户定稿：/m)
const decide=h.start(extra,2,'继续新货架。分拣定稿色改为橘黄。');decide.answer();decide.end()
assert.ok(store.saveNow({allowIdle:true}))
assert.ok((await h.project(setup,{action:'update',id:subject.id,revision:1,source:epId(extra,2),fields:{stage:'分拣定稿色改为橘黄。'}})).ok)
const sharedQuote=projectPlan(desk,'继续新货架',1600,estimate)
assert.match(sharedQuote.text,/^用户定稿：分拣定稿色改为橘黄。 \[ep:cal-s-constraint:2 #/m)
assert.match(sharedQuote.text,/^阶段：分拣定稿色改为橘黄。 \[ep:cal-s-constraint:2\]/m)
assert.equal((await h.project(setup,{action:'revoke',id:subject.id,revision:2,source:epId(extra,2)})).ok,true)
const lost=projectPlan(desk,'继续新货架',1600,estimate)
assert.match(lost.text,/本段没有用户定稿证据/);assert.doesNotMatch(lost.text,/橘黄|^用户定稿：/m)
h.close()
console.log('PASS projects-019',JSON.stringify({previousEstimated:previous.tokens,projectEstimated:estimate(firstText),firstMs:+ms.toFixed(2),isolatedTurnEstimates:metered.estimates,syntheticUsage:metered.usage,queries:projectContinuation.queries.length}))
