// Child of writers-018 only. Require a random test home and verify it before importing the store.
import assert from 'node:assert/strict'
import { realpathSync, existsSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { once } from 'node:events'

const [target, operation, num] = process.argv.slice(2)
const root=realpathSync(fileURLToPath(new URL('../',import.meta.url)))
const home=realpathSync(process.env.DSH_HOME)
assert.equal(dirname(home),root);assert.match(basename(home),/^test-016-[a-zA-Z0-9]{6}$/)
assert.equal(process.env.DSH_ROOM_DIR,join(home,'房间 room'))
assert.equal(process.env.MEMORY_BRAIN_DATA_DIR,undefined)
assert.ok(existsSync(join(home,'writer-fixture')))
const mod = name => import(pathToFileURL(join(target,'lib','orbit',name+'.js')).href)
const store = await mod('store'), trace = await mod('trace')
assert.equal(store.ROOT,join(home,'memory-brain'))
const path=join(store.ROOT,'recall-counts.json'), id='synthetic-star'
const viewer={scope:'self',chatKey:''}
const job=Number(num), docId=`writer-${job}`
const initial=trace.recallCountOf(id)
const message=once(process,'message');process.send({ready:true,initial})
assert.equal((await message)[0],'go')
const result={written:0,failed:0,issues:{}}
if (operation==='crash') {
  const {withFileLease}=await mod('file-transaction')
  withFileLease(path,()=>process.exit(73))
} else if(operation==='count') {
  for(let i=0;i<20;i++){
    const reply=await (trace.recordRecall??trace.noteRecall)({sessionId:`session-${job}`,turn:i+1,...viewer,ids:[id,id],at:10000+i})
    if(reply?.key)result.written++
    if(reply?.ok===false)result.failed++
    if(!reply?.key){const code=reply?.ioCode ? `${reply.ioCode}:${reply.operation}` : reply?.code??'not-visible-or-duplicate';result.issues[code]=(result.issues[code]??0)+1}
  }
} else if(operation==='others') {
  const docs=await mod('knowledge'), room=await mod('room')
  for(let j=0;j<3;j++){
    const saved=docs.saveDocument(viewer,{id:docId,title:docId,body:`body ${job}.${j}`})
    assert.ok(saved.ok,JSON.stringify(saved));assert.equal(saved.version,j+1)
  }
  assert.ok(trace.notePending({chatKey:`group:${job+1}`,ids:[docId]}))
  room.touchSelf(docId,'ok',{[docId]:job});assert.ok(room.flushRoom())
} else throw Error('unknown-test-operation')
process.send(result);process.disconnect()
