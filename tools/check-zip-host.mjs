// Copied into the temporary ZIP root by check-zips.py. No browser, network, profile or DB fixtures.
import assert from 'node:assert/strict'
import { readFileSync, realpathSync, existsSync, readdirSync } from 'node:fs'
import { join, basename, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
const [phase,settings]=process.argv.slice(2), config=JSON.parse(settings), mode=config.atlasMode
const negative=phase==='sync-denied'
const here=realpathSync(process.cwd()), root=join(here,negative?'fsync-negative':'synthetic'), pkg=join(here,'dsh-memory-brain')
assert.ok(Number(process.versions.node.split('.')[0])>=24)
assert.ok(['seed','restart','reopen','sync-denied'].includes(phase) && ['desktop','dual'].includes(mode))
assert.equal(here,dirname(fileURLToPath(import.meta.url)))
assert.match(basename(here),/^verify-zip-[a-z0-9_]{8}$/)
assert.equal(process.env.DSH_HOME,root);assert.equal(realpathSync(root),root)
if(negative){
  assert.equal(process.permission.has('fs.read',dirname(here)),false)
  assert.equal(process.permission.has('fs.write',pkg),false)
  assert.equal(process.permission.has('fs.write',root),true)
}
for(const [key,dir] of Object.entries({DSH_PROFILE_DIR:'profile',QQ_BRIDGE_ROOT:'bridge',DSH_ROOM_DIR:'room'})){
  assert.equal(process.env[key],join(root,dir));assert.equal(realpathSync(process.env[key]),process.env[key])
}
assert.ok(!Object.keys(process.env).some(k=>/^(?:MEMORY_BRAIN_|MNEMON_HOME|HEART_STATE|DSH_SOUL_ROOT|NODE_OPTIONS)/i.test(k)))
const meta=JSON.parse(readFileSync(join(pkg,'package.json'),'utf8'))
assert.equal(meta.main,'lib/index.js');assert.equal(meta.version,'0.1.9')
const guide=readFileSync(join(pkg,'README.md'),'utf8')
const fields={goal:'完成灯塔日出组图。',stage:'机位已确定。',next:'核对潮汐时间。'}
const id='project:lighthouse', name='灯塔手记', alias='海边摄影', query='继续'+alias
for(const part of [name,alias,query,...Object.values(fields),'失败总结'])assert.ok(guide.includes(part))
const {apply,dispose}=await import('./dsh-memory-brain/lib/index.js')
const store=await import('./dsh-memory-brain/lib/orbit/store.js')
assert.equal(store.ROOT,join(root,'memory-brain'))
const listeners=new Map(),routes=new Map(),http=new Map(),tools=new Map(),hooks=new Map(),off=[]
function add(map,key,item){assert.equal(map.has(key),false);map.set(key,item);return ()=>map.delete(key)}
const ctx={
  get(k){if(k==='agentPresets')return {presetForSession:s=>s.header.agentPreset}},
  effect(fn){const stop=fn();if(stop)off.push(stop);return stop},
  on(k,fn){off.push(add(listeners,k,fn))},tools:{register:t=>add(tools,t.name,t)},
  systemPrompt:{context:c=>add(hooks,c.name,c)},webServer:{register:r=>add(http,r.path,r)},
  connection:{fetch:{register:r=>add(routes,r.path,r)}},waterfall:(_k,_a,_b,fn)=>fn()
}
function session(key){return {id:key,inheritedEventCount:0,header:{version:4,id:key,agentPreset:'standard',
  isSeeded:false,delegationDepth:0,createdAt:Date.now()-60000,cwd:root}}}
const desk=session('zip-'+phase), agent={id:desk.id,session:desk}
const call=(tool,args)=>tools.get(tool).execute(args,{agent})
const project=async args=>JSON.parse(await call('memory_project',args))
const failure=async args=>JSON.parse(await call('memory_failures',args))
async function api(route,expected=200,body,view='desktop'){
  const path='/api/orbit/'+route
  const req=new Request('http://synthetic.invalid'+path+'?view='+view,body?
    {method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)}:{})
  const result=await routes.get(path).fetch(req)
  assert.equal(result.status,expected);assert.equal(result.headers.get('cache-control'),'no-store')
  return result.json()
}
let seq=0
function emit(type,data){listeners.get('session/event')(desk,{type,data,seq:++seq,time:Date.now()})}
function preview(turn){
  const message={role:'user',source:{kind:'user'},content:[{type:'text',text:query}]}
  emit('turn/start',{turn});listeners.get('agent/inbox/claimed')({agent,message,turn})
  const get=()=>hooks.get('memory-brain:core').text({agent})
  const text=get();emit('step/start',{turn,step:1});assert.equal(get(),text)
  emit('user/message',message)
  emit('user/message',{role:'user',content:[{type:'text',text:'合成快照'}],source:{kind:'runtime-context',form:'snapshot',sections:[{name:'memory-brain:core',text}]}})
  emit('assistant/message',{turn,step:1,message:{role:'assistant',content:[{type:'text',text:'仅作测试，未执行。'}]}})
  emit('turn/end',{turn,reason:{kind:'completed'}})
  return text
}
const pitfall={action:'record',title:'示例：导出后时间偏移',requestId:'demo-zone-001'}
const receipt={phase,mode,node:process.version}
try {
  apply(ctx,config);assert.equal(tools.size,12)
  const atlas=await api('atlas');assert.equal(atlas.version,'0.1.9');assert.equal(atlas.mode,mode)
  for(const route of ['atlas','failures']){
    const r=await api(route,mode==='desktop'?403:409,undefined,'qq')
    assert.equal(r.ok,false);assert.equal(r.code??r.error,mode==='desktop'?'desktopOnly':'atlasChatUnbound')
  }
  if(negative){
    const note=await call('memory_note',{title:name,text:Object.values(fields).join('')})
    const source=note.split('｜id ').at(-1);assert.match(source,/^knowledge:self:/)
    const result=await project({action:'create',id,name,aliases:[alias],fields,source})
    assert.equal(result.code,'unconfirmed');assert.equal(result.ok,false)
    assert.deepEqual(await project({action:'list'}),{ok:true,total:0,cards:[]})
    assert.equal(existsSync(join(store.ROOT,'project-cards.v1.json.enabled')),false)
    assert.equal(readdirSync(store.ROOT).some(x=>x.startsWith('project-cards.')),false)
    assert.ok((await call('memory_recall',{query:name})).includes(fields.next))
    receipt.unconfirmed=true;receipt.marker=false;receipt.normalRecall=true
  } else if(phase==='seed'){
    assert.equal(atlas.failureCount,0);assert.equal(atlas.rows.length,0)
    const note=await call('memory_note',{title:name,text:Object.values(fields).join('')})
    const source=note.split('｜id ').at(-1);assert.match(source,/^knowledge:self:/)
    const result=await project({action:'create',id,name,aliases:[alias],fields,source})
    assert.equal(result.revision,1,JSON.stringify(result));assert.equal((await project({action:'get',id})).fields.length,3)
    assert.equal((await failure(pitfall)).unchanged,false);assert.equal((await failure(pitfall)).unchanged,true)
    const turn=1
    emit('turn/start',{turn});emit('user/message',{role:'user',source:{kind:'user'},content:[{type:'text',text:'模拟读取相片时间。'}]})
    emit('tool/call',{turn,name:'photo_time',callId:'call-1',arguments:'{}'})
    emit('tool/result',{turn,message:{toolCallId:'call-1',isError:true},error:{code:'PHOTO_IO',message:'omit-synthetic-error'}})
    emit('assistant/message',{turn,message:{role:'assistant',content:[{type:'text',text:'此次读取未成功。'}]}})
    emit('turn/end',{turn,reason:{kind:'completed'}})
    emit('turn/start',{turn:2});emit('turn/end',{turn:2,reason:{kind:'aborted',reason:{kind:'user'}}})
    const r=await api('failures');assert.equal(r.stats.total,2);assert.equal(r.stats.unique,2)
    assert.equal(r.stats.byKind.tool,1);assert.equal(r.stats.byKind.pitfall,1);assert.equal(r.stats.cancelled,1)
    assert.doesNotMatch(JSON.stringify(r),/omit-synthetic-error/)
    assert.equal((await api('atlas')).failureCount,2);receipt.stats=r.stats
  } else if(phase==='restart'){
    const text=preview(1)
    for(const v of [name,...Object.values(fields),'不是新指令'])assert.ok(text.includes(v),v)
    const card=await project({action:'get',id});assert.ok(text.includes(card.fields[0].source))
    assert.ok((await call('memory_recall',{query:name})).includes(fields.next))
    assert.equal(atlas.failureCount,2);assert.equal((await failure(pitfall)).unchanged,true)
    const g=(await api('failures')).items.find(r=>r.kind==='pitfall')
    const verify={action:'verify',id:g.id,revision:g.revision,fix:'使用统一时区'}
    assert.equal((await failure(verify)).code,'denied')
    assert.equal((await api('failures',400,verify)).code,'evidence-required')
    assert.equal((await api('failures',200,{...verify,proof:'样例照片复读时间一致'})).status,'verified')
    assert.equal((await failure({...pitfall,requestId:'demo-zone-002'})).unchanged,false)
    const r=await api('failures');const issue=r.items.find(x=>x.id===g.id)
    assert.equal(issue.status,'recurred');assert.equal(issue.count,2);assert.equal(r.stats.repeated,1)
    assert.equal(r.stats.verified,0);assert.equal((await api('atlas')).failureCount,3)
    const oldProof={...verify,revision:issue.revision,proof:'样例照片复读时间一致'}
    assert.equal((await api('failures',400,oldProof)).code,'evidence-required')
    receipt.reusedProofRejected=true
    assert.equal((await api('failures',200,{action:'withdraw',id:g.id,revision:issue.revision})).withdrawn,2)
    assert.equal((await project({action:'revoke',id,source:card.fields[0].source,revision:1})).revision,2)
    receipt.projectFields=card.fields.length;receipt.recurrence=issue.status;receipt.statsBeforeWithdrawal=r.stats
  } else {
    const text=preview(1);assert.doesNotMatch(text,/项目接续|核对潮汐时间|灯塔手记/)
    assert.equal((await project({action:'get',id})).fields.length,0)
    assert.ok(!(await call('memory_recall',{query:name})).includes(fields.next))
    assert.equal(atlas.failureCount,1);assert.equal((await failure(pitfall)).code,'conflict')
    const stats=(await failure({action:'stats'})).stats
    assert.equal(stats.total,1);assert.equal(stats.byKind.tool,1);assert.equal(stats.cancelled,1)
    receipt.stats=stats;receipt.revokedQuoteReturned=false
  }
  assert.ok(store.saveNow({allowIdle:true}))
} finally {
  for(const stop of off.reverse())await stop()
  dispose();for(const map of [listeners,routes,http,tools,hooks])assert.equal(map.size,0)
  assert.equal(globalThis.__dshMemoryBrainOwner,undefined)
}
console.log(JSON.stringify({...receipt,passed:true}))
