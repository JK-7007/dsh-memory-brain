import {mod,store,pkg} from './isolate.mjs'
import assert from 'node:assert/strict'
import {readFileSync,existsSync,mkdirSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {runInNewContext} from 'node:vm'
const {backfill}=await mod('orbit/backfill')
const {failureOperation}=await mod('orbit/failures')
const {atlasPayload,atlasSettings}=await mod('orbit/atlas')
const self={scope:'self',chatKey:''}, now=Date.now()-3000
const events=[['turn/start',{turn:1}],['user/message',{source:{kind:'user'},role:'user',content:[{type:'text',text:'测试：给木星照片加上拍摄日期。'}]}],
  ['tool/call',{turn:1,name:'stamp',callId:'t1',arguments:'{}'}],
  ['tool/result',{turn:1,message:{toolCallId:'t1',isError:true},error:{code:'TEST_IO'}}],
  ['assistant/message',{turn:1,message:{content:[{type:'text',text:'拍摄日期未能写进照片。'}]}}],
  ['turn/end',{turn:1,reason:{kind:'completed'}}],['turn/start',{turn:2}],
  ['turn/end',{turn:2,reason:{kind:'error',error:{code:'READ_TIMEOUT',message:'OMIT_THIS_TEXT'}}}]
].map(([type,data],seq)=>({seq,type,data,time:now+seq}))
const header=id=>({id,agentPreset:'standard',version:4,isSeeded:false,createdAt:now-500})
let enabled=true, problem='', closes=0, flushes=0
const db={async stat(id){return {header:header(id),eventCount:events.length}},async flush(){flushes++;if(problem==='io')throw Error('io')},
  async open(id,access){return {id,access,header:header(id),inheritedEventCount:0,
    async read(offset,n){return {events:problem==='partial'&&offset>0?[]:events.slice(offset,offset+Math.min(3,n))}},
    async close(){closes++;if(problem==='leave')enabled=false;if(problem==='rebound'&&id==='second')writeFileSync(join(store.ROOT,'session-chat.json'),JSON.stringify({first:'group:45'}))}}}}
const go=apply=>backfill(db,{scope:'self',sessionIds:['first','second'],apply,admit:()=>enabled})
mkdirSync(store.ROOT,{recursive:true})
const preview=await go(false);assert.equal(preview.ok,true);assert.equal(preview.results[0].incidentCandidates,2);assert.equal(flushes,0)
for(problem of ['partial','io','leave','rebound']){
  enabled=true;const r=await go(true)
  assert.equal(r.ok,false,problem);assert.equal(r.reason,['partial','io'].includes(problem)?'read-failed':'denied')
  assert.equal(existsSync(store.STORE_PATH),false);assert.equal(existsSync(join(store.ROOT,'failures')),false)
}
writeFileSync(join(store.ROOT,'session-chat.json'),'{}');problem=''
const first=await go(true);assert.equal(first.ok,true)
assert.deepEqual(first.results.map(x=>[x.created,x.incidentsAdded]),[[1,2],[1,2]])
assert.equal(store.getAtom('ep:first:2'),null)
const replay=await go(true);assert.equal(replay.ok,true);assert.equal(replay.results.reduce((a,r)=>a+r.incidentsAdded+r.created,0),0)
const list=()=>failureOperation(self,{action:'list'},{now:now+1500})
assert.equal(list().stats.total,4);assert.equal(list().stats.unique,4);assert.doesNotMatch(JSON.stringify(list()),/OMIT_THIS_TEXT/)
assert.equal(atlasPayload(atlasSettings({}),'desktop').body.failureCount,4)
assert.ok(store.updateAtom('ep:first:1',{title:'改写了这条记忆'}));assert.ok(store.saveNow());assert.equal(list().stats.total,3)
assert.equal(failureOperation(self,{action:'stats'},{now:now+131*86400000}).stats.total,0)
assert.equal(closes,13);assert.ok(flushes>0)
// Check only the production pure functions and static wiring, never a mock DOM.
const code=readFileSync(join(pkg,'lib/client.js'),'utf8')
function part(a,b){const i=code.indexOf('function '+a+'('),j=code.indexOf('function '+b+'(',i);assert.ok(i>0&&j>i);return code.slice(i,j)}
const helpers=runInNewContext('const {abs,hypot}=Math,clamp=(x,l,h)=>Math.min(h,Math.max(l,x));'+part('validGeneration','mountSurvey')+part('seatCaption','movePaperLabels')+';({matchesView,savingReview,pageOfIssues,seatCaption})',{}, {timeout:1000})
const view={view:'qq',generation:'a'.repeat(32)}
assert.ok(helpers.matchesView(view,view));assert.ok(!helpers.matchesView(view,{...view,generation:'b'.repeat(32)}))
assert.ok(!helpers.matchesView(view,{...view,view:'desktop'}));assert.equal(helpers.matchesView({},{}),false)
assert.ok(helpers.savingReview({type:'failures',busy:true,saving:true}));assert.ok(!helpers.savingReview({type:'failures',busy:true,saving:false}))
assert.deepEqual([0,1,12,13,24,25].map(n=>helpers.pageOfIssues(24,n)),[0,0,0,12,12,24])
let seats=0
for(const [w,h] of [[360,480],[768,500],[1360,780],[1840,980]])for(const scale of [.45,1,1.5,3,5]){
  const fixed=[{x:75,y:25,w:145,h:45,fixed:true},{x:w-75,y:h-25,w:140,h:45,fixed:true}]
  for(let i=0;i<7;i++){
    const x=Math.max(1,Math.min(w-1,w*.5+w*(i-3)*scale/8)),y=h/2+(i%2?1:-1)*h*.1
    const q={x,y,w:76,h:22,edge:14},out=helpers.seatCaption(w,h,q,x,y+48,fixed)
    assert.ok(out.x>=45&&out.x<=w-45&&out.y>=18&&out.y<=h-18)
    assert.ok(fixed.every(b=>Math.abs(b.x-out.x)>=(b.w+q.w)/2||Math.abs(b.y-out.y)>=(b.h+q.h)/2))
    fixed.push({...out,w:q.w,h:q.h});seats++
  }
}
const radar=part('mood','hideMenu');assert.doesNotMatch(radar,/<circle/);assert.match(radar,/pointer-events="all"/);assert.match(radar,/role="button"/)
for(let n=0;n<9;n++)for(const stem of ['drive','driver'])assert.ok(code.includes(stem+n+':['))
for(const feature of ['+failureNode()','if(!s.labels||q.hidden)','memo.generation!==snapshot.generation','x-memory-generation','if(savingReview(s.panel))return','failure:','aria-busy'])assert.ok(code.includes(feature),feature)
console.log(`PASS failure replay, truncated reads, owner changes, binding revocation, source expiry, ${seats} label positions, client guards (not a live UI test)`)
