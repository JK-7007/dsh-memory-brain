import {root,home,store,mod,pkg} from './isolate.mjs'
import assert from 'node:assert/strict'
import { fork } from 'node:child_process'
import { readFileSync,writeFileSync,mkdirSync,realpathSync,existsSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
const baseline=process.argv[2]==='--baseline'
const target=baseline?realpathSync(process.argv[3]):pkg
const meta=JSON.parse(readFileSync(join(target,'package.json'),'utf8'))
assert.equal(meta.name,'dsh-memory-brain');if(baseline)assert.equal(meta.version,'0.1.7')
const child=fileURLToPath(new URL('./writer-child.mjs',import.meta.url))
const counts=join(store.ROOT,'recall-counts.json'),id='synthetic-star'
const json=path=>JSON.parse(readFileSync(path,'utf8'))
writeFileSync(join(home,'writer-fixture'),'offline')
assert.ok(store.insertAtom({id,kind:'memory',scope:'self',text:'合成计数项',createdAt:Date.now()}));assert.ok(store.saveNow())
const initial={version:1,counts:{[id]:100},seen:[],preserve:'ok'}
writeFileSync(counts,JSON.stringify(initial))
function group(operation,n=5) {
  // Synchronize AFTER all processes read the initial counter. A cold-start
  // stress test without this barrier can miss deterministic last-writer loss.
  const procs=[];const ready=[],results=[]
  for(let i=0;i<n;i++){
    const proc=fork(child,[target,operation,String(i)],{cwd:root,stdio:['ignore','inherit','inherit','ipc'],timeout:20000})
    procs.push(proc)
    results.push(new Promise((resolve,reject)=>{
      let reply
      proc.on('error',reject)
      proc.on('message',msg=>{
        if(msg.ready){
          ready.push(msg.initial)
          if(ready.length===n) for(const p of procs)p.send('go')
        } else reply=msg
      })
      proc.on('close',code=>{
        if(code!==(operation==='crash'?73:0))return reject(Error(`${operation} child ${i} exit=${code}`))
        resolve(reply)
      })
    }))
  }
  return Promise.allSettled(results).then(rows=>{
    for(const r of rows)if(r.status==='rejected')throw r.reason
    assert.equal(ready.length,n);assert.equal(new Set(ready).size,1)
    return rows.map(r=>r.value)
  })
}
const trace=await mod('orbit/trace')
assert.equal(trace.recallCountOf(id),100)
const receipts=await group('count')
const after=json(counts),replayed=await group('count',1),total=json(counts).counts[id]
if(receipts.some(row=>row.written!==20))console.log('receipt diagnostics',receipts)
console.log(JSON.stringify({version:meta.version,processes:5,attempts:100,reported:receipts.reduce((a,r)=>a+r.written,0),
  before:100,firstTotal:after.counts[id],replayed:20,newOnReplay:replayed[0].written,finalTotal:total,expected:200}))
if(!baseline){
  assert.equal(after.preserve,'ok');assert.equal(after.counts[id],200);assert.equal(total,200);assert.equal(replayed[0].written,0)
  assert.equal(trace.recallCountOf(id),200,'reload other writers without restarting')
  assert.ok(receipts.every(r=>r.written===20 && !r.failed))
  const {withFileLease}=await mod('orbit/file-transaction')
  const hit={scope:'self',chatKey:'',sessionId:'after-crash',turn:1,ids:[id],at:100}
  const busy=withFileLease(counts,()=>trace.noteRecall(hit))
  assert.equal(busy.ok,false);assert.equal(busy.code,'busy');assert.equal(json(counts).counts[id],200)
  await group('crash',1);assert.ok(existsSync(counts+'.lock'))
  assert.equal(trace.noteRecall(hit).ok,true,'reclaim dead PID before retry')
  assert.equal(trace.noteRecall(hit),null);assert.equal(json(counts).counts[id],201)
  const good=readFileSync(counts);writeFileSync(counts,'{bad')
  const retry={...hit,turn:2}
  assert.equal(trace.noteRecall(retry).ok,false);assert.equal(readFileSync(counts,'utf8'),'{bad')
  writeFileSync(counts,good);assert.equal(trace.noteRecall(retry).ok,true);assert.equal(json(counts).counts[id],202)
  const room=join(process.env.DSH_ROOM_DIR,'state.json');mkdirSync(process.env.DSH_ROOM_DIR,{recursive:true})
  writeFileSync(room,JSON.stringify({members:{her:{keep:1}},notes:['preserve']}))
  await group('others')
  const roomState=json(room),kb=json(join(store.ROOT,'knowledge','self','store.json'))
  assert.deepEqual(roomState.members.her,{keep:1});assert.deepEqual(roomState.notes,['preserve'])
  assert.equal(kb.docs.length,5);assert.ok(kb.docs.every(doc=>doc.versions.length===3))
  for(let i=0;i<5;i++){
    assert.equal(roomState.members.self[`writer-${i}`],i)
    assert.deepEqual(trace.takePending(`group:${i+1}`).ids,[`writer-${i}`]);assert.equal(trace.takePending(`group:${i+1}`),null)
  }
  const modRoom=await mod('orbit/room');writeFileSync(room,'{bad');modRoom.touchSelf('unconfirmed')
  assert.equal(modRoom.flushRoom(),false);assert.equal(readFileSync(room,'utf8'),'{bad')
  console.log('PASS legacy counter and retry; dead lease, corrupt-file preservation, five writers × three knowledge versions, room patch and pending claims')
}
