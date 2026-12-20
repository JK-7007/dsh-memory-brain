import {store,mod,home,baseline} from './isolate.mjs'
import assert from 'node:assert/strict'
import {readFileSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'

// Only synthetic fixtures beneath isolate.mjs's disposable test-016 root.
const K=await mod('orbit/knowledge'), {createPrivateKnowledgeLookup}=await mod('orbit/knowledge-private-lookup')
const {saveDocument,setDocumentShare,listDocuments,listTopics,searchDocuments,readDocument,visibleDoc}=K
const desk={scope:'self',chatKey:''}, pv=n=>({scope:'her',chatKey:'private:'+n}), gv=n=>({scope:'her',chatKey:'group:'+n})
const file=join(store.ROOT,'knowledge','self','store.json'), json=f=>JSON.parse(readFileSync(f,'utf8')), put=(f,v)=>writeFileSync(f,JSON.stringify(v,null,1))
  const save=(viewer,id,title,body,extra={})=>saveDocument(viewer,{doc:id,title,body,text:body,topic:'ops',...extra})
const read=(viewer,id,options={},to)=>readDocument(viewer,id,options,to), search=(viewer,q,to,only)=>searchDocuments(viewer,{q,limit:20},to,only)
const has=(xs,id)=>xs.some(d=>(d.doc?.id??d.id)===id)
const now=Date.now()
let checkLabel='fixtures'
const check=(label,fn)=>{checkLabel=label;try{return fn()}catch(e){console.error('FAILED CHECK '+label);console.error(e);process.exit(1)}}
const outcome=(name,check)=>{try{check();return {name,result:'passed'}}catch(e){return {name,result:'FAILED',message:String(e?.message||e).slice(0,500)}}}

// Reproductions stay observational in baseline; the repaired behavior is strict in normal mode.
let saved=false
let evidence={}
const result=outcome('M16.3 knowledge',()=>{
  // Native document storage and normal desktop/desktop-scoped her reads/writes.
  const save1=save(gv(111),'g1','组一标题','GROUP_111_V1'); check('first save',()=>assert.equal(save1.ok,true,JSON.stringify(save1)))
  const update1=save(gv(111),'g1','组一标题','GROUP_111_V2',{expectedRevision:save1.doc.revision}); check('second save',()=>assert.equal(update1.ok,true,JSON.stringify(update1)))
  check('seed g2',()=>assert.equal(save(gv(222),'g2','组二标题','GROUP_222_ONLY').ok,true))
  check('seed p123',()=>assert.equal(save(pv(123),'p123','私聊标题','PRIVATE_123_ONLY').ok,true))
  check('seed self',()=>assert.equal(save(desk,'selfdoc','桌面标题','DESKTOP_ONLY').ok,true))
  function readJsonDoc(id){return id==='g1'?json(join(store.ROOT,'knowledge','her@group-111','store.json')).docs[0]:id==='p123'?json(join(store.ROOT,'knowledge','her@private-123','store.json')).docs[0]:json(file).docs.find(d=>d.id===id) || json(store.ROOT+'/knowledge/self/store.json').docs.find(d=>d.id===id)}
  function requireBody(viewer,id,text,options,to){
    const got=read(viewer,id,options,to)
    if(typeof got?.text!=='string' || got.text!==text) throw new Error('READ '+id+' '+JSON.stringify(viewer)+' '+JSON.stringify(options)+' length '+got?.text?.length+'/'+text.length)
  }
  function requireHidden(viewer,id,options,to){const got=read(viewer,id,options,to);if(got!==null)throw new Error('VISIBLE '+id+' '+JSON.stringify(viewer)+' '+JSON.stringify(options))}
  check('native visibility',()=>{assert.ok(has(listDocuments(gv(111),{limit:100}),'g1')); assert.ok(!has(listDocuments(gv(111),{limit:100}),'g2'))})
  assert.ok(has(search(gv(111),''),'g1')); assert.ok(!has(search(gv(111),''),'g2'))
  requireBody(gv(111),'g1','GROUP_111_V1',{version:1}); requireBody(gv(222),'g2','GROUP_222_ONLY'); requireBody(pv(123),'p123','PRIVATE_123_ONLY'); requireBody(desk,'selfdoc','DESKTOP_ONLY')
  requireHidden(gv(111),'g2'); requireHidden(gv(222),'g1'); requireHidden(pv(123),'g1'); requireHidden(gv(123),'p123'); requireHidden(desk,'g1')
  requireHidden(gv(222),'selfdoc'); requireHidden(pv(123),'selfdoc')
  assert.equal(save(gv(333),'g3','组三标题','GROUP_333_ONLY').ok,true)
  requireHidden(gv(111),'g3'); requireHidden(gv(222),'g3'); requireHidden(desk,'g3')

  const bodyA='SHARED_A_START '+('共享正文'.repeat(70))+' SHARED_A_END'
  assert.equal(save(desk,'a','共享手册',bodyA,{keywords:['a_kw'],source:'manual'}).ok,true)
  let a
  check('lookup own doc',()=>{a=searchDocuments(desk,{q:'SHARED_A_START'}).find(h=>h.doc.id==='a').doc; assert.equal(a.version,1)})
  const grantA=setDocumentShare(desk,{doc:'a',version:1,expectedRevision:a.revision,enabled:true,expiresAt:now+60_000},'private:123')
  let sharedEnabled=grantA.ok===true && readJsonDoc('a').share?.recipient==='private:123'
  if(!baseline)assert.equal(sharedEnabled,true,JSON.stringify(grantA))
  check('first grant',()=>assert.equal(grantA.ok,true,JSON.stringify(grantA)))
  let hitA
  if(sharedEnabled){
    hitA=search(pv(123),'SHARED_A_START','private:123')[0]; assert.ok(hitA)
    assert.equal(hitA.doc.id,'a'); assert.equal(hitA.version,1)
    assert.ok(hitA.excerpt.includes('SHARED_A_START'))
    check('shared A search and pagination',()=>{
    const p1=read(pv(123),'a',{chars:200,offset:0},'private:123'), p2=read(pv(123),'a',{chars:200,offset:p1.nextOffset},'private:123')
    assert.equal(p1.text+p2.text,bodyA); assert.equal(p2.text,bodyA.slice(200)); assert.equal(p1.nextOffset,200); assert.equal(p2.nextOffset,null)
    assert.ok(has(listDocuments(pv(123),{limit:100},'private:123'),'a'))
    assert.ok(listTopics(pv(123),'private:123').some(t=>t.id==='ops'))})
    requireHidden(pv(124),'a',{},'private:124'); requireHidden(pv(124),'a'); requireHidden(gv(123),'a',{},'private:123'); requireHidden(gv(123),'a',{},'group:123')
    // Recipient argument and actual bound viewer must agree; it never grants authority by itself.
    requireHidden(pv(124),'a',{},'private:123'); requireHidden(gv(111),'a',{},'private:123')
    requireHidden(pv(123),'a',{},'private:124')
    // Optional shared-only view is exactly chat-bound receipts, with a frozen projection.
    assert.deepEqual(search(pv(123),'SHARED_A_START','private:123',true).map(h=>h.doc.id),['a'])
    assert.equal(search(pv(123),'PRIVATE_123_ONLY','private:123',true).length,0)
    assert.equal(search(pv(124),'SHARED_A_START','private:123',true).length,0)
    assert.equal(search(gv(123),'SHARED_A_START','private:123',true).length,0)
    assert.equal(search(pv(123),'GROUP_111_V2','private:123').length,0)
    // Desktop private editor still works, and its full native history is independent of share grants.
    check('owner full-body read',()=>{requireBody(desk,'a',bodyA,{chars:20000}); requireBody(desk,'a',bodyA,{version:1,chars:20000})})
    check('owner private save',()=>{
    const own=save(desk,'selfdoc','桌面标题','DESKTOP_PRIVATE_UPDATED',{expectedRevision:readJsonDoc('selfdoc').revision})
    assert.equal(own.ok,true); requireBody(desk,'selfdoc','DESKTOP_PRIVATE_UPDATED'); requireHidden(pv(123),'selfdoc')
    requireBody(pv(123),'p123','PRIVATE_123_ONLY'); requireBody(gv(111),'g1','GROUP_111_V2')})
  }

  // Untrusted/relaxed or contradictory viewers: no widening to all her or desktop.
  const forged=[{scope:'her',relaxed:true},{scope:'her',relaxed:true,ownerView:true},{scope:'her',chatKey:'',relaxed:true},{scope:'her',chatKey:'group:111',relaxed:true},{scope:'her',chatKey:'group:111',ownerView:true},{scope:'self'},{scope:'self',chatKey:'group:111'},{scope:'self',relaxed:true},{scope:'self',relaxed:true,ownerView:true},{scope:'admin',chatKey:''},null]
  const listing=forged.map(v=>{try{return listDocuments(v,{limit:100}).map(d=>d.id)}catch{return 'threw'}})
  const searching=forged.map(v=>{try{return searchDocuments(v,{q:''}).length}catch{return 'threw'}})
  const reading=forged.map(v=>{try{return Boolean(readDocument(v,'p123')?.text)}catch{return 'threw'}})
  evidence={listing,searching,reading}
  if(!baseline){
    assert.ok(listing.every(ids=>Array.isArray(ids)&&ids.length===0),JSON.stringify(listing))
    assert.ok(searching.every(n=>n===0),JSON.stringify(searching))
    assert.ok(reading.every(v=>v===false),JSON.stringify(reading))
    for(const v of forged){assert.deepEqual(listTopics(v),[]);assert.equal(save(v,'forged-doc','伪造','BAD').ok,false)}
    assert.equal(read(desk,'forged-doc'),null)
  }
  // Missing, invalid, or contradictory ownership in the raw store never falls back to self or relaxed her.
  const original=json(file)
  const badOwnership=[{id:'missing-scope',scope:undefined,chatKey:'',title:'ORPHAN_A',topic:'ops',versions:[{version:1,body:'ORPHAN_UNKNOWN_A',createdAt:now}]},{id:'unknown-scope',scope:'public',chatKey:'',title:'ORPHAN_B',topic:'ops',versions:[{version:1,body:'ORPHAN_UNKNOWN_B',createdAt:now}]},{id:'missing-chat',scope:'her',title:'ORPHAN_C',topic:'ops',versions:[{version:1,body:'ORPHAN_UNKNOWN_C',createdAt:now}]},{id:'bad-chat',scope:'her',chatKey:'private:0123',title:'ORPHAN_D',topic:'ops',versions:[{version:1,body:'ORPHAN_UNKNOWN_D',createdAt:now}]},{id:'self-with-chat',scope:'self',chatKey:'group:111',title:'ORPHAN_E',topic:'ops',versions:[{version:1,body:'ORPHAN_UNKNOWN_E',createdAt:now}]}]
  put(file,{version:1,docs:[...original.docs,...badOwnership]})
  const orphanReads=[desk,...forged.slice(0,5),gv(111)].map(v=>{try{return readDocument(v,'missing-scope')?.text||null}catch{return 'threw'}})
  const orphanVisible=[desk,gv(111),pv(123)].map(v=>visibleDoc(badOwnership[0],v))
  evidence={...evidence,orphanReads,orphanVisible}
  if(!baseline){assert.ok(orphanReads.every(v=>v===null),JSON.stringify(orphanReads));assert.ok(orphanVisible.every(v=>v===false));assert.ok(!has(listDocuments(desk,{limit:100}),'missing-scope'));assert.ok(!has(listDocuments(desk,{limit:100}),'self-with-chat'));assert.ok(!has(search(gv(111),'ORPHAN_UNKNOWN'),'missing-scope'))}
  if(baseline){saved=true;return}

  // Persisted grant expiry, even when cached bridge results still exist.
  const b='SHARED_B_V1 '+('撤回正文'.repeat(55))
  assert.equal(save(desk,'b','撤回手册',b).ok,true)
  let hitB,grantB,lookup,bridgeB,bPage,live,lease,bridgeHits,bridgeChecks=[]
  if(sharedEnabled){
    const beforeB=searchDocuments(desk,{q:'SHARED_B_V1'}).find(h=>h.doc.id==='b').doc
    grantB=setDocumentShare(desk,{doc:'b',version:1,expectedRevision:beforeB.revision,enabled:true,expiresAt:now+60_000},'private:123'); check('grant B',()=>assert.equal(grantB.ok,true,JSON.stringify(grantB)))
    check('revoked grant initial share',()=>{
    hitB=search(pv(123),'SHARED_B_V1','private:123')[0]; assert.ok(hitB); bridgeB=search(pv(123),'SHARED_B_V1','private:123',true)
    assert.deepEqual(Object.keys(hitB.doc).sort(),['aliases','id','keywords','tags','title','topic','updatedAt','version'])
    assert.equal(Object.hasOwn(hitB.doc,'shared'),false)
    live={chatKey:'private:123',sessionId:'session-a',generation:3,botId:'bot-a'}; lease={chatKey:live.chatKey,sessionId:live.sessionId,generation:live.generation,botId:live.botId}; bridgeHits=search(pv(123),'SHARED_B_V1','private:123',true)
    lookup=createPrivateKnowledgeLookup(()=>live)
    assert.deepEqual(lookup.search(lease,'SHARED_B_V1'),[{id:'b',title:'撤回手册',version:1,excerpt:hitB.excerpt}])
    assert.equal(lookup.verify(lease,'SHARED_B_V1',lookup.search(lease,'SHARED_B_V1')),true)
    assert.equal(lookup.verify(lease,'SHARED_B_V1',bridgeHits),false,'raw search envelopes are not bridge hits')})
    for(const bad of [{...lease,chatKey:'private:124'},{...lease,chatKey:'group:123'},{...lease,sessionId:'session-b'},{...lease,generation:4},{...lease,botId:'bot-b'}])check('identity '+JSON.stringify(bad),()=>assert.throws(()=>lookup.search(bad,'SHARED_B_V1'),/knowledge lookup denied/))
    // Live bridge is authoritative: generation/session/chat changes invalidate old hits.
    live={...live,generation:4}; assert.equal(lookup.verify(lease,'SHARED_B_V1',bridgeHits),false); assert.equal(lookup.verify({...lease,generation:4},'SHARED_B_V1',lookup.search({...lease,generation:4},'SHARED_B_V1')),true)
    check('bridge identity changes',()=>{live={...live,chatKey:'private:124'}; assert.equal(lookup.verify(lease,'SHARED_B_V1',bridgeHits),false); assert.throws(()=>lookup.search({...lease,chatKey:'private:124'},'SHARED_B_V1'),/knowledge lookup denied/)
    live={...live,chatKey:'group:123'}; assert.equal(lookup.verify({...lease,chatKey:'group:123'},'SHARED_B_V1',bridgeHits),false)})
    live={chatKey:'private:123',sessionId:'session-a',generation:3,botId:'bot-a'}
    check('non JSON bridge receipt',()=>assert.equal(lookup.verify(lease,'SHARED_B_V1',{toJSON:()=>JSON.stringify(bridgeHits)}),false))
    bPage=read(pv(123),'b',{chars:200,offset:0},'private:123'); assert.equal(bPage.truncated,true)
    // Preserve cached receipt from before expiry; force persisted grant past its boundary.
    const d=readJsonDoc('b'); d.share.expiresAt=Date.now()-1; put(file,{version:1,docs:json(file).docs.map(x=>x.id==='b'?d:x)})
    check('expired share search and pagination',()=>{assert.equal(search(pv(123),'SHARED_B_V1','private:123').length,0,'expired search')
    assert.equal(read(pv(123),'b',{chars:200,offset:bPage.nextOffset},'private:123'),null,'expired next page')
    assert.equal(read(pv(123),'b',{},'private:123'),null,'expired read')
    assert.equal(lookup.verify(lease,'SHARED_B_V1',bridgeHits),false,'expired bridge verify'); assert.deepEqual(lookup.search(lease,'SHARED_B_V1'),[])
    assert.ok(!has(listDocuments(pv(123),{limit:100},'private:123'),'b'),'expired list')})
    // Bridge lease, independent of doc expiry, invalidates cached hits once live expiry passes.
    live={...live,expiresAt:Date.now()-1}
    assert.equal(lookup.verify(lease,'SHARED_B_V1',bridgeHits),false,'expired live bridge')
    live={chatKey:'private:123',sessionId:'session-a',generation:3,botId:'bot-a'}
    // Enablement still requires explicit bounded expiry; never refresh an old grant in place.
    assert.equal(setDocumentShare(desk,{doc:'b',version:1,expectedRevision:searchDocuments(desk,{q:''}).find(h=>h.doc.id==='b').doc.revision,enabled:true},'private:123').ok,false,'no indefinite share')
    assert.equal(setDocumentShare(desk,{doc:'b',version:1,expectedRevision:searchDocuments(desk,{q:''}).find(h=>h.doc.id==='b').doc.revision,enabled:true,expiresAt:now-1},'private:123').ok,false,'already expired share')
    assert.equal(setDocumentShare(desk,{doc:'b',version:1,expectedRevision:searchDocuments(desk,{q:''}).find(h=>h.doc.id==='b').doc.revision,enabled:true,expiresAt:now+60_000},'group:123').ok,false,'group recipient')
    check('bounded explicit re-enable',()=>{const fresh=setDocumentShare(desk,{doc:'b',version:1,expectedRevision:searchDocuments(desk,{q:''}).find(h=>h.doc.id==='b').doc.revision,enabled:true,expiresAt:Date.now()+60_000},'private:123'); assert.equal(fresh.ok,true,JSON.stringify(fresh));assert.equal(fresh.doc.revision,searchDocuments(desk,{q:''}).find(h=>h.doc.id==='b').doc.revision)})
    const p1=read(pv(123),'b',{chars:200,offset:0},'private:123'), p2=read(pv(123),'b',{chars:200,offset:p1.nextOffset},'private:123'); assert.ok(p1.text); assert.ok(p2.nextOffset===null||p2.text)
    // Named revocation only by explicit owner; persisted removal revokes cached bridge receipt.
    check('explicit revoke',()=>{const revoked=setDocumentShare(desk,{doc:'b',version:1,expectedRevision:searchDocuments(desk,{q:''}).find(h=>h.doc.id==='b').doc.revision,enabled:false}); assert.equal(revoked.ok,true,JSON.stringify(revoked))
    assert.equal(lookup.verify(lease,'SHARED_B_V1',bridgeHits),false,'revoked bridge verify'); assert.equal(read(pv(123),'b',{},'private:123'),null,'revoked read'); assert.equal(search(pv(123),'SHARED_B_V1','private:123').length,0)
    assert.ok(!has(listDocuments(pv(123),{limit:100},'private:123'),'b'))
    assert.equal(setDocumentShare(desk,{doc:'b',version:1,expectedRevision:searchDocuments(desk,{q:''}).find(h=>h.doc.id==='b').doc.revision,enabled:false}).unchanged,true,'idempotent revoke')})
    check('revoke unchanged write',()=>{const current=searchDocuments(desk,{q:''}).find(h=>h.doc.id==='b').doc;const unchanged=save(desk,'b','撤回手册',b,{expectedRevision:current.revision}); assert.equal(unchanged.ok,true,JSON.stringify(unchanged)); assert.equal(unchanged.unchanged,true); assert.equal(read(pv(123),'b',{},'private:123'),null)})
    const currentB=searchDocuments(desk,{q:'SHARED_B_V1'}).find(h=>h.doc.id==='b').doc
    const next=save(desk,'b','撤回手册','SHARED_B_V2 '+('新版正文'.repeat(55)),{expectedRevision:currentB.revision}); assert.equal(next.ok,true,JSON.stringify(next)); assert.equal(next.version,2); assert.equal(next.supersedes,1)
    assert.equal(read(pv(123),'b',{},'private:123'),null); assert.equal(search(pv(123),'SHARED_B_V2','private:123').length,0)
    assert.equal(search(pv(123),'SHARED_B_V1','private:123').length,0,'old version no inherit on write')
    check('grant v2',()=>{const en2=setDocumentShare(desk,{doc:'b',version:2,expectedRevision:next.doc.revision,enabled:true,expiresAt:Date.now()+60_000},'private:123'); assert.equal(en2.ok,true,JSON.stringify(en2))})
    assert.equal(read(pv(123),'b',{},'private:123')?.version,2); assert.equal(read(pv(123),'b',{version:2},'private:123')?.text.startsWith('SHARED_B_V2'),true)
    assert.equal(read(pv(123),'b',{version:1},'private:123'),null)
  }

  // New version with no grant: old historical text is inaccessible even after it was previously a shared grant.
  if(sharedEnabled){
    const currentB=searchDocuments(desk,{q:'SHARED_B_V2'}).find(h=>h.doc.id==='b').doc
    const v3=save(desk,'b','撤回手册','SHARED_B_V3_PRIVATE '+('未共享正文'.repeat(55)),{expectedRevision:currentB.revision}); assert.equal(v3.ok,true); assert.equal(v3.version,3)
    for(const version of [null,1,2,3])requireHidden(pv(123),'b',{version},'private:123')
    assert.equal(search(pv(123),'SHARED_B_V2','private:123').length,0,'old v2 after write')
    assert.equal(search(pv(123),'SHARED_B_V3_PRIVATE','private:123').length,0,'new v3 not shared')
  }

  // Strict reader cannot use readable local filesystem directory names or invalid chat ids.
  if(!baseline){
    for(const bad of ['0','00','0123','private:0','private:0123','private:-1','private:01','group:0123','group:0','groups:111','private:123/x','private:123:30',''])requireHidden({scope:'her',chatKey:bad},'p123')
    assert.equal(save({scope:'her',chatKey:'private:0'},'invalid-chat','x','secret').ok,false)
    assert.equal(save({scope:'unknown',chatKey:''},'invalid-scope','x','secret').ok,false)
  }

  // New grants default bounded even when no explicit lifetime (if accepted) must not be indefinite.
  if(!baseline && sharedEnabled){
    const d='D_DEFAULT_TTL'; assert.equal(save(desk,'d',d,'DEFAULT_TTL_BODY').ok,true)
    const r=setDocumentShare(desk,{doc:'d',version:1,expectedRevision:readJsonDoc('d').revision,enabled:true},'private:123')
    if(!r.ok){assert.equal(r.ok,false,'needs explicit timing')}else{const exp=readJsonDoc('d').share.expiresAt;assert.ok(Number.isSafeInteger(exp)&&exp>Date.now()&&exp<=Date.now()+24*3600e3,'bounded expiry')}
  }
  saved=true
})
console.log('mode='+(baseline?'baseline-015':'working')+' isolated='+(store.ROOT.startsWith(home)?'yes':'NO'))
console.log(JSON.stringify(result))
if(baseline){
  // Repros include structural mismatches, never a pass on the vulnerable implementation.
  console.log('BASELINE repro evidence (no timeout/sleep): '+JSON.stringify(evidence))
}
if(!saved){console.log('CHECK FAILED: '+result.message);process.exitCode=1}
