// Same fixtures on the original and the fixed build. No profile or real sessions.
import {store,mod} from './isolate.mjs'
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {readFileSync,writeFileSync} from 'node:fs'
const {createMemoryCore,estimate}=await mod('orbit/memory-core')
const {attachCapture}=await mod('orbit/capture')
const {projectHostProjection:project,identifyProject,projectOperation}=await mod('orbit/projects')
const {validateReceipt}=await mod('orbit/host-receipt')
const time=Date.now()-600000
const session=id=>({id,inheritedEventCount:0,header:{id,version:4,agentPreset:'standard',isSeeded:false,createdAt:time-60000}})
const owner=session('accuracy-owner'), core=createMemoryCore({},{memoryBudget:1600})
const sha=s=>createHash('sha256').update(s).digest('hex')
let send
attachCapture({on(k,f){if(k==='session/event')send=f},effect(f){return f()}},core)
const add=(slug,name,alias)=>{
  const id='project:'+slug,source='note:'+slug,goal='核查批号-'+slug
  assert.ok(store.insertAtom({id:source,title:name,kind:'knowledge',scope:'self',text:goal,createdAt:time-2000,session:owner.id,source:{origin:'memory_note',sessionId:owner.id,originVersion:16,originScope:'self'}}))
  assert.ok(store.saveNow({allowIdle:true}))
  assert.ok(projectOperation(owner,{id,name,aliases:[alias],source,fields:{goal},action:'create'}).ok)
  return id
}
function turn(s,n,text){
  let seq=n*100
  const emit=(type,data)=>send(s,{type,data,seq:seq++,time:time+seq})
  const message={role:'user',source:{kind:'user'},content:[{type:'text',text}]}
  emit('turn/start',{turn:n});core.claim({agent:{id:s.id,session:s},turn:n,message})
  const preview=core.paragraph(s)
  emit('user/message',message)
  const accepted=core.paragraph(s)
  emit('assistant/message',{turn:n,step:1,message:{role:'assistant',content:[{type:'text',text:'已记录本次任务。'}]}})
  emit('turn/end',{turn:n,reason:{kind:'completed'}})
  assert.ok(store.saveNow({allowIdle:true}))
  return {preview,accepted,source:store.getAtom(`ep:${s.id}:${n}`)?.source}
}
const atlas=add('checks-atlas','校核星图','记忆插件')
add('checks-draw','绘图工房','插画任务')
add('checks-news','进度简报','进度日报')
for(const [index,op,escaped] of [[1,'<','&lt;'],[2,'>','&gt;'],[3,'&lt;','&amp;lt;'],[4,'<=','&lt;='],[5,'>=','&gt;=']]){
  test(`original operator, digest, live quote and rendered budget: ${op}`,()=>{
    const name='阈值检查'+index, id=add('checks-sign'+index,name,'载荷'+index)
    const raw=`定稿：阈值 ${op} 5。`,q='继续'+name
    const s=session('op-'+index),reply=turn(s,1,q+'。'+raw)
    assert.equal(reply.source?.projectId,id)
    const {receipt:r,hostSnapshot:snap}=project(owner,q,1600,estimate)
    const w=snap.rows.find(row=>row.key==='decision');assert.ok(w,'missing user decision')
    const original=store.getAtom(w.source).raw.slice(w.offset,w.offset+w.length)
    assert.equal(original,raw);assert.equal(w.text,original);assert.equal(w.textDigest,sha(original))
    assert.ok(r.text.includes('阈值 '+escaped+' 5。'),r.text);assert.doesNotMatch(r.text,/[<>]/u)
    assert.equal(r.items.find(row=>row.key==='decision').text,raw)
    assert.equal(r.tokens,estimate(r.text));assert.equal(r.finalDecision.pointer.textDigest,sha(raw))
    assert.ok(validateReceipt(r,{hostSnapshot:snap,estimate}).verified)
    const altered=structuredClone(r);altered.text=altered.text.replace('阈值 '+escaped,'阈值  ')
    assert.ok(!validateReceipt(altered,{hostSnapshot:snap,estimate}).verified)
    for(const limit of [0,1,40,80,r.tokens-1,r.tokens,r.tokens+1]){
      const p=project(owner,q,limit,estimate);assert.ok(estimate(p.receipt.text)<=limit)
      if(p.receipt.finalDecision.shown)assert.ok(p.receipt.text.includes('阈值 '+escaped+' 5。'))
      if(limit===r.tokens)assert.equal(p.plan.text,r.text)
    }
  })
}
const ignored=['今天看到记忆插件的新闻','不要恢复记忆插件','先别接着做记忆插件','不用再接续记忆插件',
  '今天看到记忆插件这个项目的新闻','记忆插件先不继续了','我不想继续记忆插件','请把“恢复记忆插件”译成英文',
  '不要再继续记忆插件','他说“恢复记忆插件”','今天收到进度简报','今天读到进度日报','do not resume 记忆插件',
  '记忆插件的英文是啥','记忆插件','别接着做记忆插件了','继续陌生项目','我只是提到记忆插件，别恢复它',
  '今天讨论 project:checks-atlas 的命名','把记忆插件写在标题上，继续喝茶']
for(const [i,q] of ignored.entries())test('does not select, inject or bind: '+q,()=>{
  const s=session('mention-'+i),start=turn(s,1,'继续记忆插件')
  assert.match(start.accepted,/核查批号-checks-atlas/)
  const current=turn(s,2,q),next=turn(s,3,'继续')
  for(const item of [current,next]){
    assert.doesNotMatch(item.preview+item.accepted,/核查批号|项目接续|项目待辨认/)
    assert.equal(item.source?.projectId,undefined)
  }
  assert.equal(identifyProject(s,q,atlas),null)
  assert.equal(project(s,q,1600,estimate,{current:atlas,currentAuthorized:true}).receipt.mode,'none')
})
test('explicit project, status question, prior continuation, and manual lookup remain distinct',()=>{
  for(const q of ['继续记忆插件','记忆插件项目现在到哪了？','上次记忆插件的进度如何？','恢复记忆插件','继续 project:checks-atlas','继续记忆插件。定稿色改为钴蓝。']){
    assert.equal(identifyProject(owner,q),atlas,q)
    assert.equal(project(owner,q,1600,estimate).plan.id,atlas,q)
  }
  assert.equal(project(owner,'记忆插件',1600,estimate,{manual:true}).plan.id,atlas)
  assert.equal(project(owner,'继续',1600,estimate).plan.status,'none')
  const s=session('positive-carry');turn(s,1,'继续记忆插件')
  assert.match(turn(s,2,'继续').preview,/核查批号-checks-atlas/)
  assert.match(turn(s,3,'继续插画任务').preview,/核查批号-checks-draw/)
  assert.doesNotMatch(turn(s,4,'继续').preview,/核查批号-checks-atlas/)
})

// The prior 26 checks stay unchanged. Every additional probe goes through
// capture, not just the exported text classifier. No reference to a real DB.
const evidence=await mod('orbit/evidence')
const author=(i,raw)=>{
  const name='探针'+String(i).padStart(3,'0')+'号',id=add('proof-'+i,name,'实验证词'+i+'号')
  const q='继续'+name,s=session('op-proof-'+i)
  const reply=turn(s,1,q+'。'+raw)
  assert.equal(reply.source?.projectId,id)
  const read=()=>project(owner,q,1600,estimate)
  const decisions=()=>read().receipt.items.filter(v=>v.key==='decision').map(x=>x.text)
  return {id,s,q,read,decisions,history:()=>projectOperation(owner,{action:'history',id}).entries}
}
for(const [i,value] of ['!= 5','!== 5','!flag','!!ready','!(x && y)','MAX_COUNT','a || b','a && b','a * b','MAX_LOAD >= 25 && MAX_LOAD != 30','a &gt; b','a &#x3e; b','~0xFF','🔭_T'].entries()){
  test('literal expression preserved: '+value,()=>{
    const raw='定稿：本次条件为 '+value+'。',p=author(i,raw)
    assert.deepEqual(p.decisions(),[raw])
    const {hostSnapshot,receipt}=p.read(), w=hostSnapshot.rows.find(row=>row.key==='decision')
    assert.equal(store.getAtom(w.source).raw.slice(w.offset,w.offset+w.length),raw)
    assert.equal(w.textDigest,sha(raw));assert.ok(validateReceipt(receipt,{hostSnapshot,estimate}).verified)
    assert.equal(receipt.tokens,estimate(receipt.text));assert.equal(receipt.finalDecision.status,'present')
  })
}
for(const [i,raw] of ['这个方案不采用钴蓝。','这个项目并没有确定采用钴蓝。','界面主色不是钴蓝。','这个方案不要改成钴蓝。','配色先不定稿。',
  '他说‘定稿色改为钴蓝’。','她说：把主色改成黄色。','同事提到定稿色改为青色。','据说配色定稿为橙色。','“定稿色改为红色。”',
  '他说：“只看这个例子。定稿色改为黄。”','如果验收合格，就采用钴蓝。','假如后面没问题再定稿。','等合作方确认后再改为钴蓝。',
  '要是变更生效，主题就改成蓝色。','我还没决定是否定稿。','本项目配色怎么定稿。','我不知道配色是否改为红色。','小蓝说这版确定用金色。'].entries()){
  test('not a positive user decision: '+raw,()=>{
    const p=author(30+i,raw)
    assert.deepEqual(p.decisions(),[]);assert.equal(p.read().receipt.finalDecision.status,'none')
    assert.ok(!p.history().some(e=>e.status==='confirmed'&&e.kind==='decision'))
  })
}
for(const q of ['不要告诉我记忆插件的进度','记忆插件的进展不用汇报','别给我看记忆插件下一步','我不想知道记忆插件的定稿','无需讲记忆插件到哪了',
  '继续 project:checks-atlas 和 project:missing-id','继续 project:missing-id，还是 project:checks-atlas','请勿展示记忆插件的进展']){
  test('negative status or unresolved second id: '+q,()=>{
    assert.equal(identifyProject(owner,q,atlas),null)
    const p=project(owner,q,1600,estimate,{current:atlas,currentAuthorized:true})
    assert.equal(p.receipt.mode,'none');assert.deepEqual(p.receipt.items,[])
  })
}
test('switch with an explicit verb and a follow-up question in the next sentence',()=>{
  const s=session('explicit-switch'),q='现在改做潮汐海报了。请告诉我目前画到哪、下一步做什么、有没有已经定稿的颜色或待定事项，以及我从哪里核对。'
  const id=add('switch-tide','潮汐海报','海浪版')
  turn(s,1,'继续记忆插件');const r=turn(s,2,q)
  assert.equal(r.source?.projectId,id)
  for(const t of [r.preview,r.accepted,turn(s,3,'继续').accepted]){
    assert.match(t,/核查批号-switch-tide/);assert.doesNotMatch(t,/核查批号-checks-atlas/)
  }
  for(const t of ['我不想改做潮汐海报了。下一步做什么？','听说他改做潮汐海报了。进度如何？','我读到潮汐海报的报道。接下来喝茶。'])assert.equal(identifyProject(owner,t),null)
})
test('all specified ids must resolve, distinct ids never auto-select one',()=>{
  for(const manual of [true,false]){
    assert.equal(project(owner,'继续 project:checks-atlas 和 project:missing-id',1600,estimate,{manual}).receipt.mode,'none')
    assert.equal(project(owner,'继续 project:checks-atlas 和 project:checks-draw',1600,estimate,{manual}).receipt.mode,'ambiguous')
    assert.equal(project(owner,'继续 project:checks-atlas 和 project:checks-atlas',1600,estimate,{manual}).plan.id,atlas)
  }
})
test('explicit new topic does not overturn the preceding independent decision',()=>{
  const p=author(70,'发布日期定为周五。界面主色改为钴蓝。')
  assert.deepEqual(p.decisions().sort(),['发布日期定为周五。','界面主色改为钴蓝。'].sort())
  turn(p.s,2,p.q+'。他说“界面主色改为金色”。')
  assert.deepEqual(p.decisions().sort(),['发布日期定为周五。','界面主色改为钴蓝。'].sort())
})
test('a real correction keeps its negative half and replaces only that decision',()=>{
  const last='不对，改口：不用金色了，这版定稿色改为钴蓝。'
  const p=author(71,'界面定稿色先定金色。发布日期定为周五。'+last)
  assert.deepEqual(p.decisions().sort(),['发布日期定为周五。',last].sort())
})
test('old false witnesses are rechecked without rewriting old evidence or promoting stale history',()=>{
  const p=author(72,'定稿：阈值 != 5。这个方案不采用钴蓝。他说“定稿色改为青色”。如果验收通过就改成蓝色。')
  const file=evidence.EVIDENCE_PATH,bytes=readFileSync(file),db=JSON.parse(bytes),b=db.buckets['self:'+p.id]
  const old=b.entries.find(e=>e.author==='user'&&e.label.startsWith('定稿：阈值'))
  assert.ok(old);const a=store.getAtom(`ep:${p.s.id}:1`),span=a.source.userSpans[0]
  const words=['定稿：阈值 !','这个方案不采用钴蓝。','他说“定稿色改为青色”。','如果验收通过就改成蓝色。']
  b.entries=words.map((label,i)=>{
    const clauseStart=a.raw.indexOf(label)-span.start;assert.ok(clauseStart>0)
    return {...old,key:'bad'+i,clauseStart,clauseEnd:clauseStart+label.length,clauseIndex:i,label,status:'confirmed',polarity:'positive',terms:evidence.termsOf(label)}
  })
  const forged=JSON.stringify(db)
  try{
    writeFileSync(file,forged)
    assert.deepEqual(p.decisions(),[])
    assert.ok(!p.history().some(e=>e.status==='confirmed'))
    const a1=evidence.evidenceAnswer({scope:'self',currentProject:p.id,sessionId:p.s.id,viewer:{scope:'self',chatKey:''},allowedSourceIds:[a.id],query:'定稿'})
    assert.ok(!a1.items.some(e=>e.kind==='prefer'));assert.equal(readFileSync(file,'utf8'),forged)
  } finally {writeFileSync(file,bytes)}
})

// All cancellation and attribution probes start with a valid, independent
// witness. Dropping all decisions, or storing an effective rejection, fails.
const initial='定稿：LATENCY 改为 5 ms。'
const next='定稿：LATENCY 改为 8 ms。'
const unchanged=[
  '定稿：LATENCY 改为 8 ms，刚才这句作废。',
  '定稿：LATENCY 改为 8 ms, 这条撤回。',
  '定稿：LATENCY 改为 8 ms，还是算了。',
  '定稿：LATENCY 改为 8 ms，先别改。',
  '定稿：LATENCY 改为 8 ms 作废。',
  '定稿：LATENCY 改为 8 ms。刚才这句作废。',
  '定稿：LATENCY 改为 8 ms；撤回上句。',
  '以下是同事原话：\n'+next,
  '同事说：\r\n\r\n'+next,
  '会议记录摘录：\n第一项：节省开销。\n'+next,
  '例如：\n'+next,
  '转述如下：\n- '+next+'\n- 定稿：LATENCY 改为 12 ms。',
  '同事要求：\n'+next,
  '如果后续验收通过，\n'+next,
  '下面仅供参考：\n'+next,
  '同事说：'+next+'定稿：LATENCY 改为 9 ms。',
]
for(const [i,text] of unchanged.entries())test('withdrawn or attributed text cannot replace a prior decision: '+i,()=>{
  const p=author(80+i,initial);assert.deepEqual(p.decisions(),[initial])
  const r=turn(p.s,2,p.q+'。'+text);assert.equal(r.source?.projectId,p.id)
  assert.deepEqual(p.decisions(),[initial],text)
  assert.equal(p.history().filter(e=>e.status==='confirmed').length,1)
  assert.ok(!p.history().some(e=>['rejected','superseded','conflict'].includes(e.status)))
})
test('a clearly marked end of a report permits the owner’s own next decision',()=>{
  const p=author(98,'同事原话：\n'+next+'\n转述结束。\n'+initial)
  assert.deepEqual(p.decisions(),[initial]);assert.equal(p.history().length,1)
})
test('an abandoned draft followed by an unambiguous change keeps the replacement',()=>{
  const p=author(99,initial)
  const change='原来的 5 ms 作废，定稿：LATENCY 改为 8 ms。'
  turn(p.s,2,p.q+'。'+change);assert.deepEqual(p.decisions(),[change])
  assert.equal(p.history().find(e=>e.quote===initial).status,'superseded')
})
const value1='定稿：LATENCY 目标 5 ms。',value2='定稿：LATENCY 目标 8 ms。'
for(const [i,type] of ['active','revoked','revoked-new-window','false-witness','forged-terms','missing-span','unreadable'].entries())test('only a valid active witness affects a later write: '+type,()=>{
  const invalid='如果验收通过，定稿：LATENCY 目标 5 ms。'
  const p=author(100+i,type==='false-witness'?'定稿：PINCOUNT 目标 5 ms。'+invalid:type==='forged-terms'?'定稿：PINCOUNT 目标 5 ms。':value1)
  const id=`ep:${p.s.id}:1`, file=evidence.EVIDENCE_PATH
  const raw=()=>JSON.parse(readFileSync(file,'utf8')),rows=db=>db.buckets['self:'+p.id].entries
  if(type.startsWith('revoked')){
    assert.equal(projectOperation(owner,{action:'revoke',id:p.id,source:id,revision:1}).revision,2)
    assert.deepEqual(p.decisions(),[]);assert.deepEqual(p.history(),[])
  }else if(['false-witness','forged-terms','missing-span'].includes(type)){
    const db=raw(),e=rows(db)[0],a=store.getAtom(id)
    if(type==='false-witness'){
      e.clauseStart=a.raw.indexOf(invalid)-a.source.userSpans[0].start
      e.clauseEnd=e.clauseStart+invalid.length;e.label=invalid;e.terms=evidence.termsOf(invalid)
    }else if(type==='forged-terms')e.terms=['LATENCY']
    else e.seq+=1
    writeFileSync(file,JSON.stringify(db))
    if(type!=='forged-terms')assert.deepEqual(p.decisions(),[])
  }else if(type==='unreadable'){
    assert.ok(store.forgetAtom(id));assert.ok(store.saveNow({allowIdle:true}))
    assert.ok(store.getPersistedAtom(id).forgotten);assert.deepEqual(p.decisions(),[])
  }
  const fresh=type==='revoked'?p.s:session('new-scope-'+i)
  const other=turn(fresh,2,p.q+'。'+value2);assert.equal(other.source?.projectId,p.id)
  const entry=rows(raw()).find(e=>e.label===value2);assert.ok(entry)
  if(type==='active'){
    assert.equal(entry.status,'conflict');assert.deepEqual(p.decisions(),[])
    assert.equal(p.history().filter(e=>e.status==='conflict').length,2)
  }else{
    assert.equal(entry.status,'confirmed');assert.deepEqual(entry.conflictWith,[]);assert.deepEqual(entry.supersedes,[])
    assert.ok(p.decisions().includes(value2));assert.ok(!p.decisions().includes(value1))
  }
})
test('a retired newer decision never revives its predecessor, even on a later fresh write',()=>{
  const p=author(110,initial);turn(p.s,2,p.q+'。'+next)
  assert.deepEqual(p.decisions(),[next])
  assert.ok(projectOperation(owner,{action:'revoke',id:p.id,revision:1,source:`ep:${p.s.id}:2`}).ok)
  assert.deepEqual(p.decisions(),[])
  turn(session('new-scope-final'),1,p.q+'。'+value2)
  assert.deepEqual(p.decisions(),[value2]);assert.equal(p.history().find(x=>x.quote===initial).status,'superseded')
})
test('elliptical corrections require a unique adjacent decision; they never guess a different subject',()=>{
  const p=author(111,'定稿：阈值 5。发布日期定为周五。')
  turn(p.s,2,p.q+'。更正：改成 9。')
  assert.deepEqual(p.decisions().sort(),['定稿：阈值 5。','发布日期定为周五。'].sort())
  assert.ok(!p.history().some(e=>e.status==='superseded'))
})
test('a one-word subject explicitly corrected in an adjacent turn stays separate from unrelated decisions',()=>{
  const p=author(112,'定稿：阈值 5。发布日期定为周五。')
  turn(p.s,2,p.q+'。更正：阈值改成 9。')
  assert.deepEqual(p.decisions().sort(),['更正：阈值改成 9。','发布日期定为周五。'].sort())
})
test('a subjectless correction across a different session cannot retire another window’s decision',()=>{
  const p=author(113,'定稿：阈值 5。')
  turn(session('new-context'),2,p.q+'。更正：改成 9。')
  assert.deepEqual(p.decisions(),['定稿：阈值 5。'])
})
test('do not infer the referent across an intervening conversation',()=>{
  const p=author(114,'定稿：阈值 5。')
  turn(p.s,2,'今天的天气如何？');turn(p.s,3,p.q+'。更正：改成 9。')
  assert.deepEqual(p.decisions(),['定稿：阈值 5。'])
})

// Independent witness and withdrawal checks. Keep the exact original quote;
// a resolved pronoun is an extra reference, never a rewrite of that quote.
const retire=(p,n,revision=1)=>{
  const r=projectOperation(owner,{action:'revoke',id:p.id,revision,source:`ep:${p.s.id}:${n}`})
  assert.equal(r.revision,revision+1)
}
for(const [i,lead] of ['同事要求','领导决定','客户昨天要求','小蓝刚才说','对方表示','助手建议','他们希望','同事让我们'].entries()){
  test('a reported directive without a colon is not an owner decision: '+lead,()=>{
    const p=author(120+i,initial)
    turn(p.s,2,p.q+'。'+lead+'把 LATENCY 改为 8 ms。')
    assert.deepEqual(p.decisions(),[initial]);assert.ok(!p.history().some(x=>x.status==='superseded'))
  })
}
for(const [i,gap] of ['现在聊颜色。','另外谈谈背景。','→\n“转一下话题。”','试验记下来了吗？'].entries()){
  test('the raw gap, not the classified index, breaks an ellipsis: '+i,()=>{
    const p=author(130+i,initial+gap+'更正：改成 BLUE。')
    assert.deepEqual(p.decisions(),[initial]);assert.deepEqual(p.history().map(x=>x.status),['confirmed'])
  })
}
for(const [i,side] of ['before','after','new-project-like-intro'].entries())test('raw boundary across turns: '+side,()=>{
  const p=author(134+i,initial+(side==='before'?'讨论一下颜色。':''))
  turn(p.s,2,p.q+'。'+(side==='after'?'开始画图。':side==='new-project-like-intro'?'继续上一幅画。':'')+'更正：改成 BLUE。')
  assert.deepEqual(p.decisions(),[initial]);assert.ok(!p.history().some(x=>x.status==='superseded'))
})
test('never auto-select a negated, quoted or reported project switch',()=>{
  for(const q of ['不要切回记忆插件','先别切回记忆插件','记忆插件不要切回','同事要求切回记忆插件','别切回 project:checks-atlas','我不想切回记忆插件了']){
    assert.equal(identifyProject(owner,q,atlas),null,q)
    assert.equal(project(owner,q,1600,estimate,{current:atlas,currentAuthorized:true}).receipt.mode,'none',q)
  }
  assert.equal(identifyProject(owner,'切回记忆插件'),atlas)
})
test('a shared unit or value is not an independent subject',()=>{
  const p=author(138,'定稿：PINCOUNT 目标 5 ms。')
  turn(p.s,2,p.q+'。'+value2)
  assert.deepEqual(p.decisions().sort(),['定稿：PINCOUNT 目标 5 ms。',value2].sort())
  turn(p.s,3,p.q+'。定稿：RETRIES 目标 8 ms。')
  assert.equal(p.decisions().length,3)
})
const five='定稿：阈值上限 5。',nine='定稿：阈值上限 9。'
for(const [i,n] of [1,2].entries())test('only an explicit project revocation resolves a conflict, side '+n,()=>{
  const p=author(140+i,five);turn(p.s,2,p.q+'。'+nine)
  assert.deepEqual(p.decisions(),[]);assert.deepEqual(p.history().map(x=>x.status),['conflict','conflict'])
  const before=readFileSync(evidence.EVIDENCE_PATH)
  // A search with a smaller whitelist must not promote a candidate.
  const narrow=evidence.readEvidence({scope:'self',viewer:{scope:'self',chatKey:''},projectKey:p.id,sessionId:p.s.id,allowedSourceIds:[`ep:${p.s.id}:1`]})
  assert.equal(narrow.length,1);assert.equal(narrow[0].status,'conflict')
  retire(p,n);const winner=n===1?nine:five
  assert.deepEqual(p.decisions(),[winner]);assert.deepEqual(p.history().map(x=>[x.quote,x.status]),[[winner,'confirmed']])
  assert.deepEqual(readFileSync(evidence.EVIDENCE_PATH),before)
  turn(p.s,3,p.q+'。定稿：阈值上限 15。');assert.deepEqual(p.decisions(),[])
  retire(p,3,2);assert.deepEqual(p.decisions(),[winner]);assert.equal(p.history().length,1)
})
test('a third assertion does not outrun a conflict, and a real correction supersedes the entire conflict',()=>{
  const p=author(143,five);turn(p.s,2,p.q+'。'+nine);turn(p.s,3,p.q+'。定稿：阈值上限 15。')
  assert.deepEqual(p.decisions(),[]);assert.equal(p.history().filter(e=>e.status==='conflict').length,3)
  retire(p,1);assert.deepEqual(p.decisions(),[])
  const fixed='更正：阈值上限改为 18。';turn(p.s,4,p.q+'。'+fixed);assert.deepEqual(p.decisions(),[fixed])
  assert.equal(p.history().filter(e=>e.status==='superseded').length,2)
  retire(p,4,2);assert.deepEqual(p.decisions(),[])
})
for(const [i,change] of ['纠正一下，改成 9。','更正：改成 9。','不对，改成 9。'].entries())test('linked subject follows raw spans, budget, edits and withdrawal: '+i,()=>{
  const p=author(145+i,five);turn(p.s,2,p.q+'。'+change)
  assert.deepEqual(p.decisions(),[change]);const x=p.read(),r=x.receipt,ptr=r.finalDecision.pointer
  assert.ok(validateReceipt(r,{hostSnapshot:x.hostSnapshot,estimate}).verified)
  assert.equal(ptr.sourceId,`ep:${p.s.id}:2`);assert.equal(ptr.subject?.source,`ep:${p.s.id}:1`)
  const sub=ptr.subject,a=store.getAtom(sub.source)
  assert.equal(sub.text,'阈值上限');assert.equal(a.raw.slice(sub.offset,sub.offset+sub.length),sub.text)
  assert.equal(sub.textDigest,sha(sub.text));assert.equal(sub.seq,101)
  assert.match(r.text,/指代主题：阈值上限/);assert.ok(!r.text.includes(five))
  for(const n of [1,40,90,120,r.tokens-1,r.tokens]){
    const small=project(owner,p.q,n,estimate).receipt
    assert.ok(estimate(small.text)<=n);assert.equal(small.text.includes(change),small.text.includes('指代主题：阈值上限'))
  }
  const fake=structuredClone(r);fake.finalDecision.pointer.subject.text='无关项目'
  assert.ok(!validateReceipt(fake,{hostSnapshot:x.hostSnapshot,estimate}).verified)
  const bad=project(owner,p.q,1600,estimate,{beforeRecheck:()=>retire(p,1)})
  assert.equal(bad.receipt.mode,'invalid');assert.deepEqual(p.decisions(),[])
  assert.ok(!p.history().some(e=>e.status==='confirmed'))
  turn(p.s,3,p.q+'。'+nine);assert.deepEqual(p.decisions(),[nine])
})
test('a chain keeps the original subject and each source is a dependency',()=>{
  const p=author(148,five);turn(p.s,2,p.q+'。更正：改成 9。');turn(p.s,3,p.q+'。再纠正一下，改成 15。')
  assert.deepEqual(p.decisions(),['再纠正一下，改成 15。']);assert.equal(p.read().receipt.finalDecision.pointer.subject.text,'阈值上限')
  retire(p,2);assert.deepEqual(p.decisions(),[]);assert.ok(!p.read().receipt.text.includes('改成 15'))
})
test('a forged or removed antecedent never grants a current decision',()=>{
  const p=author(149,five);turn(p.s,2,p.q+'。更正：改成 9。')
  const file=evidence.EVIDENCE_PATH,bytes=readFileSync(file),db=JSON.parse(bytes),b=db.buckets['self:'+p.id]
  const r=b.entries.find(x=>x.turn===2);assert.ok(r.antecedentKey)
  try{
    for(const key of [undefined,r.key,'wrong-key']){
      r.antecedentKey=key;writeFileSync(file,JSON.stringify(db));assert.deepEqual(p.decisions(),[])
    }
  }finally{writeFileSync(file,bytes)}
  assert.equal(p.decisions().length,1);assert.ok(store.forgetAtom(`ep:${p.s.id}:1`));assert.ok(store.saveNow({allowIdle:true}))
  assert.deepEqual(p.decisions(),[])
})

// Field identity and explicit withdrawal must survive a v1 catalog round trip.
// A shared value, a digit within a key, or replacing a handoff note is not consent.
const { PROJECT_FILE }=await mod('orbit/projects')
for(const [i,[a,b]] of [
  ['PANEL1','PANEL2'],['HTTP2.DELAY','HTTP3.DELAY'],['HEADER','FOOTER'],['A-1','A-2'],
  ['导航栏标题','底栏标题'],['区域1','区域2'],['备用标题','备用主题'],['PANEL_10','PANEL_11'],
].entries())test('do not merge distinct fields with matching prefixes or values: '+a,()=>{
  const first='定稿：'+a+' 改为 BLUE。',second='更正：'+b+' 改为 BLUE。'
  const p=author(150+i,first);turn(p.s,2,p.q+'。'+second)
  assert.deepEqual(p.decisions().sort(),[first,second].sort())
  assert.deepEqual(p.history().map(e=>e.status),['confirmed','confirmed'])
  const change='定稿：'+a+' 改为 WHITE。';turn(p.s,3,p.q+'。'+change)
  assert.deepEqual(p.decisions().sort(),[change,second].sort())
  assert.equal(p.history().find(e=>e.quote===first).status,'superseded')
})
for(const [i,key] of ['PANEL1','HTTP2.DELAY','A-1','区域1','备用标题','PANEL_10','PANEL1.RATE','TITLE2_3'].entries())test('linked field has an exact complete identifier: '+key,()=>{
  const p=author(160+i,'定稿：'+key+' 改为 5。');turn(p.s,2,p.q+'。更正：改成 9。')
  const {receipt,hostSnapshot}=p.read(),s=receipt.finalDecision.pointer?.subject
  assert.equal(s?.text,key);assert.equal(p.history()[0].subject?.text,key)
  assert.equal(store.getAtom(s.source).raw.slice(s.offset,s.offset+s.length),key)
  assert.ok(validateReceipt(receipt,{hostSnapshot,estimate}).verified)
})
test('a common short value cannot use the adjacent single-term fallback',()=>{
  const first='定稿：HEADER 改为 白色。',second='更正：FOOTER 改为 白色。'
  const p=author(170,first);turn(p.s,2,p.q+'。'+second)
  assert.deepEqual(p.decisions().sort(),[first,second].sort())
})
const pinStage=(p,n,revision)=>{
  const result=projectOperation(owner,{action:'update',id:p.id,revision,source:`ep:${p.s.id}:${n}`,fields:{stage:'阈值上限'}})
  assert.equal(result.revision,revision+1,JSON.stringify(result))
}
for(const [i,n] of [1,2].entries())test('handoff replacement does not resolve a conflict: '+n,()=>{
  const p=author(171+i,five);turn(p.s,2,p.q+'。'+nine)
  const original=readFileSync(evidence.EVIDENCE_PATH)
  pinStage(p,n,1);pinStage(p,3-n,2)
  assert.deepEqual(p.history().map(e=>e.status),['conflict']);assert.deepEqual(p.decisions(),[])
  assert.equal(p.read().receipt.finalDecision.status,'none')
  assert.equal(projectOperation(owner,{action:'revoke',id:p.id,revision:2,source:`ep:${p.s.id}:${n}`}).code,'revision-conflict')
  assert.deepEqual(p.decisions(),[])
  retire(p,n,3);assert.deepEqual(p.decisions(),[n===1?nine:five]);assert.deepEqual(readFileSync(evidence.EVIDENCE_PATH),original)
})
test('unknown v1 retirement reason stays conservative, malformed proof invalidates the catalog',()=>{
  const p=author(173,five);turn(p.s,2,p.q+'。'+nine);retire(p,1)
  const saved=readFileSync(PROJECT_FILE),db=JSON.parse(saved),card=db.cards.find(c=>c.id===p.id)
  assert.equal(db.schema,1);assert.deepEqual(p.decisions(),[nine])
  try {
    delete card.explicitRevoked;writeFileSync(PROJECT_FILE,JSON.stringify(db))
    assert.deepEqual(p.history().map(e=>e.status),['conflict']);assert.deepEqual(p.decisions(),[])
    for(const bad of [null,42,{},['ep:unknown:4'],[...card.retired,...card.retired]]){
      card.explicitRevoked=bad;const bytes=JSON.stringify(db);writeFileSync(PROJECT_FILE,bytes)
      assert.equal(p.read().receipt.mode,'invalid');assert.equal(projectOperation(owner,{action:'list'}).ok,false)
      assert.equal(readFileSync(PROJECT_FILE,'utf8'),bytes)
    }
  }finally{writeFileSync(PROJECT_FILE,saved)}
  assert.deepEqual(p.decisions(),[nine])
})
test('with several conflicts, every competing source needs its own explicit withdrawal',()=>{
  const p=author(174,five);turn(p.s,2,p.q+'。'+nine);turn(p.s,3,p.q+'。定稿：阈值上限 15。')
  pinStage(p,1,1);pinStage(p,2,2);retire(p,3,3)
  assert.deepEqual(p.decisions(),[]);assert.deepEqual(p.history().map(e=>e.status),['conflict'])
  retire(p,1,4);assert.deepEqual(p.decisions(),[nine])
})
test('published lighthouse walkthrough: two completed turns, blank root, close and reopen',()=>{
  const guide=readFileSync(new URL('../dsh-memory-brain/README.md',import.meta.url),'utf8')
  const ask='继续海边摄影',initial=ask+'。定稿：拍摄间隔 5 秒。',fix=ask+'。更正：改成 9 秒。'
  assert.ok(guide.includes(initial)&&guide.indexOf(fix)>guide.indexOf(initial))
  const name='灯塔手记',alias='海边摄影',id='project:photo-log',source='note:photo-log'
  const fields={goal:'完成灯塔日出组图',stage:'机位已确定',next:'核对潮汐时间'}
  const text='目标：完成灯塔日出组图。阶段：机位已确定。下一步：核对潮汐时间。'
  assert.ok(store.insertAtom({id:source,title:name,kind:'knowledge',scope:'self',text,createdAt:time-2000,session:owner.id,source:{origin:'memory_note',sessionId:owner.id,originVersion:16,originScope:'self'}}))
  assert.ok(store.saveNow({allowIdle:true}))
  assert.ok(projectOperation(owner,{action:'create',id,source,name,aliases:[alias],fields}).ok)
  const s=session('lighthouse-shoot')
  assert.equal(turn(s,1,initial).source?.projectId,id)
  assert.equal(turn(s,2,fix).source?.projectId,id)
  const verify=(root)=>{
    const {receipt:r,hostSnapshot}=project(root,ask,1600,estimate)
    assert.ok(validateReceipt(r,{hostSnapshot,estimate}).verified)
    assert.equal(r.finalDecision.pointer?.sourceId,'ep:lighthouse-shoot:2',r.text)
    assert.equal(r.finalDecision.pointer.subject?.source,'ep:lighthouse-shoot:1',r.text)
    for(const view of [r.text,turn(root,1,ask).preview]){
      for(const x of [...Object.values(fields),'指代主题：拍摄间隔','更正：改成 9 秒。','ep:lighthouse-shoot:1','ep:lighthouse-shoot:2'])assert.ok(view.includes(x),view)
      assert.ok(!view.includes('5 秒'),view)
    }
  }
  verify(session('lighthouse-blank'))
  assert.ok(projectOperation(owner,{action:'close',id,revision:1}).ok)
  const closed=turn(session('lighthouse-closed'),1,ask).preview
  assert.match(closed,/交接资料不足/);assert.doesNotMatch(closed,/灯塔手记|机位|拍摄间隔|9 秒|lighthouse-shoot/)
  const [listing]=projectOperation(owner,{action:'list',query:alias}).cards
  const card=projectOperation(owner,{action:'get',id:listing.id})
  assert.equal(card.status,'closed');assert.equal(card.revision,2)
  assert.ok(projectOperation(owner,{action:'reopen',id,revision:card.revision}).ok)
  verify(session('lighthouse-reopen'))
})
