import {store,mod,home,baseline} from './isolate.mjs'
import {readFileSync, mkdirSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {zstdCompressSync} from 'node:zlib'
import assert from 'node:assert/strict'

// All input records, mappings and indexes are synthetic scratch-store fixtures.
const {visibleTo}=await mod('orbit/scope')
const {noteSessionChat}=await mod('orbit/chat-map')
const {modelMemory}=await mod('orbit/model-memory')
const evidence=await mod('orbit/evidence')
const {searchHistory}=await mod('orbit/history-index')
const {EVIDENCE_PATH}=evidence
assert.equal(EVIDENCE_PATH,join(store.ROOT,'evidence.json'))
const now=Date.now()
const DAY=86400000
const desktop={scope:'self',chatKey:''}
const qq={scope:'her',chatKey:'group:123'}
const privateQQ={scope:'her',chatKey:'private:456'}
const otherQQ={scope:'her',chatKey:'group:789'}
for (const [sid,key] of [['qq-a','group:123'],['qq-b','private:456'],['qq-c','group:789']]) assert.ok(noteSessionChat(sid,key))

// The authority is the session header read from our isolated DSH_HOME, not query text or content.
const header=(id,preset='standard')=>({type:'session',id,agentPreset:preset,cwd:'C:\\workspace',createdAt:now,version:1,isSeeded:false})
const session=(id,preset='standard')=>({id,header:header(id,preset)})
const deskSession=session('desk')
const sessionHeader=(id,preset='standard')=>{
  const workspace=join(home,'sessions','synthetic')
  const dir=join(workspace,id);mkdirSync(dir,{recursive:true})
  writeFileSync(join(dir,'session.v4.jsonl.zstd'),zstdCompressSync(Buffer.from(JSON.stringify(header(id,preset))+'\n')))
}
for(const [id,preset] of [['desk','standard'],['qq-a','qq-chat'],['qq-b','qq-chat'],['qq-c','qq-chat']])sessionHeader(id,preset)
const mark={originVersion:16,originScope:'self'}
const parent=(turn,more={})=>({id:`ep:desk:${turn}`,kind:'episode',scope:'self',session:'desk',createdAt:now,title:`档案标题${turn}`,text:`项目阿尔法定稿：档案正文${turn} 定稿`,raw:`档案原话${turn} 定稿`,gist:`档案摘要${turn}`,keywords:[`档案${turn}`],source:{sessionId:'desk',turn,...mark},...more})
const put=(turn,more)=>store.insertAtom(parent(turn,more))
const candidate=evidence.extractCandidates({sessionId:'desk',turn:1,scope:'self',userLines:['项目阿尔法定稿：档案正文1 定稿'],userSeq:[101],time:now})[0]
assert.ok(candidate && candidate.seq===101)
const project='project-a'
const hint=options=>evidence.evidenceHint({scope:'self',projectKey:project,query:'阿尔法定稿',...options})
const read=(options={})=>evidence.readEvidence({scope:'self',projectKey:project,query:'阿尔法定稿',...options})
const leak=o=>JSON.stringify(o).includes('项目阿尔法定稿')
const answer=options=>evidence.evidenceAnswer({scope:'self',query:'阿尔法定稿',currentProject:project,...options})
const rows=()=>read({viewer:desktop})
const replay=[]
const check=(name,fn)=>{try{fn()}catch(e){if(!baseline)throw e;replay.push(name)}}

// Reproduce 0.1.5 behaviour in a dedicated run so its deliberate leaks and
// forgotten atoms never contaminate the current implementation's checks.
if(baseline){
for(const turn of [1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20])assert.ok(put(turn))
assert.equal(evidence.indexCandidates([candidate],{scope:'self',projectKey:project,now,viewer:desktop,sessionId:'desk'}).added,1)
check('edit still replays label',()=>{store.updateAtom('ep:desk:1',{text:'已经改写的内容'});assert.ok(!leak(read()));assert.equal(rows().length,0)})
check('edited parent reported unreadable',()=>{assert.equal(hint().prefer.length,0)})
check('answer replayed edited label',()=>assert.ok(!leak(answer())))
check('forget still replays label',()=>{store.forgetAtom('ep:desk:1');assert.ok(!leak(read()));assert.equal(rows().length,0)})
check('forgotten parent reported unreadable',()=>{assert.ok(!hint().gaps.includes('parent_unreadable') || hint().prefer.length>0)})
check('answer replayed forgotten label',()=>assert.ok(!leak(answer())))
check('raw JSON scratch store replay',()=>{writeFileSync(store.STORE_PATH,JSON.stringify({atoms:[parent(1,{text:'不同',raw:'不同',gist:'不同',keywords:[],source:{sessionId:'desk',turn:1}})]}));assert.equal(rows().length,0);assert.ok(!leak(read(answer())))})
const histAtoms=[parent(1,{forgotten:true}),parent(2),parent(3,{scope:'her',chatKey:'group:123',session:'qq-a',id:'ep:qq-a:3',source:{...mark,originScope:'her',sessionId:'qq-a',chatKey:'group:123',turn:3}})]
check('history returns forgotten desktop row',()=>{const r=searchHistory(histAtoms,{scope:'self',viewer:desktop,query:'档案正文'});assert.deepEqual(r.items.map(x=>x.id),['ep:desk:2'])})
check('history returns forgotten her/her-private to desktop',()=>assert.deepEqual(searchHistory(histAtoms.slice(2),{scope:'self',viewer:desktop,query:'档案正文'}).items,[]))
check('history returns forgotten rows to QQ',()=>{const herAtoms=[{...histAtoms[2],id:'ep:qq-a:3'},{...histAtoms[2],id:'ep:qq-a:4',forgotten:true}];const r=searchHistory(herAtoms,{scope:'her',viewer:qq,query:'档案正文'});assert.equal(r.total,1)})
check('history rejects private chat row for mismatched QQ caller',()=>assert.equal(searchHistory([{...histAtoms[2],id:'ep:qq-b:3',session:'qq-b',source:{...histAtoms[2].source,sessionId:'qq-b',chatKey:'private:456',turn:3}}],{scope:'her',viewer:qq,query:'档案正文'}).total,0))
console.log(`REPRO baseline=${baseline}: ${JSON.stringify(replay)}`);assert.ok(replay.length>=4);process.exit(0)
}

// Fresh visible source and independent context identities.
assert.ok(put(1))
assert.ok(put(2,{text:'项目伽利略结论：天文观测记录三号',raw:'项目伽利略结论：天文观测记录三号',keywords:['伽利略','天文']}))
const retiredCandidate={...candidate,key:'retired-evidence-key',seq:102,turn:2,kind:'progress',label:'项目伽利略结论：天文观测记录三号',terms:evidence.termsOf('项目伽利略结论：天文观测记录三号'),subjectKey:evidence.subjectKeyOf('项目伽利略结论：天文观测记录三号')}
assert.ok(retiredCandidate)
assert.equal(evidence.indexCandidates([retiredCandidate],{scope:'self',projectKey:project,now,viewer:desktop,sessionId:'desk'}).added,1)
assert.ok(store.forgetAtom('ep:desk:2'))
assert.ok(store.insertAtom({...parent(3,{...mark}),id:'ep:qq-a:3',scope:'her',chatKey:'group:123',session:'qq-a',raw:'群聊正文',text:'群聊正文',title:'群聊标题',gist:'群聊摘要',keywords:['群聊'],sessionId:'qq-a',source:{...mark,originScope:'her',sessionId:'qq-a',chatKey:'group:123',turn:3}}))
assert.ok(put(4,{text:'',raw:''}))
assert.ok(put(5,{createdAt:now-140*DAY,lastUsedAt:now-140*DAY,lastEffectiveUseAt:now-140*DAY}))
assert.ok(put(6,{createdAt:now-150*DAY,lastUsedAt:now-150*DAY,lastEffectiveUseAt:now-150*DAY}))
assert.equal(evidence.indexCandidates([candidate],{scope:'self',projectKey:project,now,viewer:desktop,sessionId:'desk'}).added,1)
assert.equal(rows().length,1)
assert.ok(leak(read({viewer:desktop,sessionId:'desk'})))
assert.ok(leak(answer({viewer:desktop,sessionId:'desk'})))
assert.ok(leak(answer()),'legacy desktop compatible projection')
assert.deepEqual(hint({viewer:desktop,sessionId:'desk'}).prefer,[candidate.key])
assert.ok(!leak(read({viewer:{...desktop,relaxed:true},sessionId:'desk'})))
assert.ok(!leak(read({viewer:privateQQ,sessionId:'qq-b'})))
assert.ok(!leak(read({viewer:otherQQ,sessionId:'qq-c'})))
assert.ok(!leak(read({viewer:qq})))
assert.equal(answer({scope:'her',viewer:qq}).items.length,0)
assert.equal(answer({scope:'self',viewer:qq,sessionId:'qq-a'}).items.length,0)
assert.ok(!leak(answer({sessionId:'desk',viewer:desktop,urlChatKey:'group:789'})))
assert.ok(leak(read({viewer:desktop,sessionId:'desk',other:'group:789'})))
assert.ok(hint({viewer:desktop,sessionId:'desk'}).gaps.includes('parent_unreadable'))
assert.equal(evidence.scrubEvidence({scope:'self',projectKey:project}).scrubbed,1)
assert.ok(!JSON.stringify(read({viewer:desktop})).includes('伽利略'))

const histRead=(scope,viewer,sessionId,query='档案正文',more={})=>searchHistory(store.listAtoms(),{scope,viewer,sessionId,query,...more})
assert.deepEqual(histRead('self',desktop,'desk').items.map(x=>x.id),['ep:desk:1'])
assert.equal(histRead('her',qq,'qq-a').total,0,'forgotten QQ row never reappears')
assert.equal(histRead('her',privateQQ,'qq-b').total,0)
assert.equal(histRead('her',otherQQ,'qq-c').total,0)
assert.equal(histRead('self',desktop,'desk',undefined,{limit:1}).items[0].excerpt,'项目阿尔法定稿：档案正文1 定稿')
assert.equal(histRead('self',desktop,'desk','档案正文',{day:'1999-01-01'}).total,0)
assert.equal(histRead('self',desktop,'desk','档案原话').total,0,'raw never a substitute')
assert.ok(leak(histRead('self',desktop,'qq-a')), 'QQ SID alone is not a desktop URL privilege; actual header must decide')
assert.equal(histRead('her',qq,'desk').total,0)
assert.equal(histRead('self',desktop,'desk',undefined,{offset:1,limit:10}).items.length,0)
// A caller can hand a tampered copy alongside the list, but only the current row can answer.
const edited={...store.getAtom('ep:desk:1'),text:'伪造的QQ群内容',title:'伪造',gist:'伪造',summary:'伪造'}
assert.ok(!JSON.stringify(searchHistory([edited],{scope:'self',viewer:desktop,sessionId:'desk',query:'伪造'})).includes('伪造'))
assert.ok(!searchHistory([edited],{scope:'self',viewer:{scope:'her',chatKey:'group:123'},sessionId:'qq-a',query:'伪造'}).items.length)

// Edit must revoke regardless of whether visible text changed; raw is a source field too.
const beforeEdit=JSON.parse(readFileSync(EVIDENCE_PATH,'utf8'))
assert.equal(typeof beforeEdit.buckets['self:project-a'].entries[0].sourceDigest,'string')
store.updateAtom('ep:desk:1',{title:'同义标题修改'})
assert.equal(rows().length,0)
assert.ok(!leak(read(answer({viewer:desktop,sessionId:'desk'}))))
assert.equal(answer().items.length,0)
assert.ok(hint().gaps.includes('parent_unreadable'))
assert.ok(evidence.scrubEvidence({scope:'self',projectKey:project}).scrubbed>=1)
assert.doesNotMatch(readFileSync(EVIDENCE_PATH,'utf8'),/项目阿尔法定稿|阿尔法定稿：必须保留/)
assert.equal(evidence.indexCandidates([candidate],{scope:'self',projectKey:project,now}).added,0,'replay cannot resurrect')
assert.equal(histRead('self',desktop,'desk').total,0)

// A removed ID stays tombstoned in the store. Its stale index cannot replay it,
// and an independently created atom with a fresh identity must not inherit that index.
assert.ok(store.removeAtom('ep:desk:1'))
assert.equal(rows().length,0)
assert.equal(put(1),null,'removed identity stays tombstoned')
assert.equal(histRead('self',desktop,'desk').total,0)
assert.ok(!leak(read()))
assert.ok(put(20,{text:'项目阿尔法定稿：档案正文20 定稿',raw:'档案原话20 定稿'}))
const freshCandidate=evidence.extractCandidates({sessionId:'desk',turn:20,scope:'self',userLines:['项目阿尔法定稿：档案正文20 定稿'],userSeq:[120],time:now})[0]
assert.ok(freshCandidate)
assert.equal(evidence.indexCandidates([freshCandidate],{scope:'self',projectKey:project,now,viewer:desktop,sessionId:'desk'}).added,1)
assert.equal(rows().length,1,'fresh identity binds to its own source digest')
assert.ok(leak(read({viewer:desktop,sessionId:'desk'})))
assert.equal(histRead('self',desktop,'desk').total,1)
// Chat identity is resolved from the live source + session header. Positive
// visibility for one QQ chat must not widen access for another reader.
const qqGroupAtom={...parent(30),id:'ep:qq-a:30',scope:'her',chatKey:'group:123',session:'qq-a',title:'群聊日程',text:'周五开组会\n仅本群可见',raw:'周五开组会',gist:'周五开组会摘要',keywords:['组会'],source:{originVersion:16,originScope:'her',sessionId:'qq-a',chatKey:'group:123',turn:30}}
const qqPrivateAtom={...parent(30),id:'ep:qq-b:30',scope:'her',chatKey:'private:456',session:'qq-b',title:'私聊暗号',text:'私聊暗号蓝鲸\n仅私聊可见',raw:'私聊暗号蓝鲸',gist:'私聊暗号摘要',keywords:['蓝鲸'],source:{originVersion:16,originScope:'her',sessionId:'qq-b',chatKey:'private:456',turn:30}}
assert.ok(store.insertAtom(qqGroupAtom))
assert.ok(store.insertAtom(qqPrivateAtom))
const chatHist=(scope,viewer,query)=>searchHistory(store.listAtoms(),{scope,viewer,query})
assert.deepEqual(chatHist('her',qq,'周五开组会').items.map(x=>x.id),['ep:qq-a:30'])
assert.deepEqual(chatHist('her',privateQQ,'私聊暗号蓝鲸').items.map(x=>x.id),['ep:qq-b:30'])
assert.equal(chatHist('her',qq,'私聊暗号蓝鲸').total,0)
assert.equal(chatHist('her',privateQQ,'周五开组会').total,0)
assert.equal(chatHist('her',otherQQ,'周五开组会').total,0)
assert.equal(chatHist('self',desktop,'周五开组会').total,0)
assert.equal(chatHist('self',desktop,'私聊暗号蓝鲸').total,0)
assert.equal(chatHist('her',undefined,'周五开组会').total,0,'missing viewer is denied')
for(const bad of ['group:0123','private:0','group:123456789012345678901','group:abc','group:123\n']) {
  assert.equal(chatHist('her',{scope:'her',chatKey:bad},'周五开组会').total,0,`malformed chat key ${JSON.stringify(bad)}`)
}
assert.equal(searchHistory([{...qqGroupAtom,text:'伪造群聊'}],{scope:'her',viewer:qq,query:'伪造群聊'}).total,0,'caller cannot substitute an unpersisted copy')
assert.equal(evidence.readEvidence({scope:'her',projectKey:project,query:'周五开组会',viewer:qq}).length,0,'chat-scoped evidence is never read through the desktop index')
// Lifetime projection: each entry is bound to its own live source, then read
// through a future clock without touching stored timestamps. Daily evidence
// never exposes a degraded label. History uses only modelMemory's projection.
for(const [turn,days,level,dailyHidden,historyQuery] of [
  [21,31,1,false,'档案摘要21'],
  [27,80,2,false,'档案27'],
  [28,140,3,true,'档案28'],
  [26,150,3,true,'档案26'],
]) {
  const text=`项目阿尔法定稿：档案正文${turn} 定稿`
  assert.ok(put(turn,{text,raw:`档案原话${turn} 定稿`,gist:`档案摘要${turn}`,keywords:[`档案${turn}`]}))
  const c=evidence.extractCandidates({sessionId:'desk',turn,scope:'self',userLines:[text],userSeq:[200+turn],time:now})[0]
  assert.ok(c && c.turn===turn && c.sessionId==='desk')
  assert.equal(evidence.indexCandidates([c],{scope:'self',projectKey:project,now,viewer:desktop,sessionId:'desk'}).added,1)
  const atom=store.getAtom(`ep:desk:${turn}`)
  assert.ok(atom)
  store.saveNow({allowIdle:true})
  assert.ok(rows().some(entry=>entry.key===c.key && entry.level===0 && entry.label),'fresh source is readable')
  assert.equal(histRead('self',desktop,'desk',`档案正文${turn}`,{now}).total,1,'fresh history uses visible text')
  const later=atom.createdAt+days*DAY
  const projected=modelMemory(atom,later)
  const archived=modelMemory(atom,later,{includeArchive:true})
  assert.equal(projected===null,dailyHidden,`day ${days}: normal projection visibility`)
  assert.equal(archived?.level,level,`day ${days}: projected readability`)
  const agedEvidence=evidence.readEvidence({scope:'self',projectKey:project,viewer:desktop,sessionId:'desk',now:later})
  if(dailyHidden) assert.equal(agedEvidence.length,0,'archived evidence is absent from the normal reader')
  else assert.ok(agedEvidence.some(entry=>entry.key===c.key && entry.level===level && !entry.label && entry.terms.length===0),'evidence retains only non-content metadata')
  assert.equal(read({viewer:desktop,sessionId:'desk',now:later}).length,0,'a query never matches scrubbed terms after degradation')
  assert.ok(!JSON.stringify(agedEvidence).includes(`档案正文${turn}`),'no raw evidence label after degradation')
  const agedHistory=histRead('self',desktop,'desk',historyQuery,{now:later})
  assert.equal(agedHistory.total,1,`day ${days}: degraded visible projection is searchable`)
  assert.equal(agedHistory.items[0].level,level)
  assert.equal(agedHistory.items[0].full,false)
  assert.equal(agedHistory.items[0].excerpt,archived.text,'history returns exactly the visible lifetime projection')
  assert.ok(!JSON.stringify(agedHistory).includes(`项目阿尔法定稿`) && !JSON.stringify(agedHistory).includes(`档案正文${turn}`) && !JSON.stringify(agedHistory).includes(`档案标题${turn}`),'history never falls back to raw or title')
  assert.equal(histRead('self',desktop,'desk',`档案正文${turn}`,{now:later}).total,0,`day ${days}: raw text is not searchable`)
  assert.equal(histRead('self',desktop,'desk',`档案摘要${turn}`,{now:later}).total,level===1?1:0,`day ${days}: gist only survives at summary level`)
  assert.ok(evidence.scrubEvidence({scope:'self',projectKey:project,viewer:desktop,sessionId:'desk',now:later}).scrubbed>=1,'degraded labels are scrubbed on disk')
  assert.ok(!readFileSync(EVIDENCE_PATH,'utf8').includes(`档案正文${turn}`),'degraded raw label is not persisted')
}
// A stale supplied row never revives a deleted/edited parent, even with a wider archive projection.
assert.equal(histRead('her',qq,'qq-a').total,0)
assert.equal(histRead('self',desktop,'desk',undefined,{now:now+150*DAY}).total,0)
console.log('PASS: evidence/history isolation, live-source verification, lifetime projections and QQ visibility')
