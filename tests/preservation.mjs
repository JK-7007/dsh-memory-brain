import {store,mod,home,baseline} from './isolate.mjs'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {join} from 'node:path'
import {writeFileSync,readFileSync,mkdirSync,statSync,readdirSync,cpSync} from 'node:fs'
import {inspectCopy,inspectBundle} from '../tools/preflight.mjs'
assert.equal(baseline,false)
const {writePersonRecord,resolvePerson}=await mod('orbit/people')
const {visibleTo}=await mod('orbit/scope')
assert.equal(inspectBundle().nodeOK,true)
const hash=b=>createHash('sha256').update(b).digest('hex')
const digest=dir=>Object.fromEntries(readdirSync(dir,{recursive:true}).sort().filter(k=>statSync(join(dir,k)).isFile()).map(k=>[k,hash(readFileSync(join(dir,k)))]))
const now=Date.now(),viewer={scope:'self',chatKey:''}
const aliases=Array.from({length:12},(_,i)=>'旧称'+i)
const person={id:'p-one',kind:'person',scope:'self',createdAt:now,title:'霓虹',aliases,text:'旧笔记'.repeat(1800)+'末尾  ',uses:12,usage:Array.from({length:75},(_,i)=>({at:i+1,kind:'legacy'})),extra:{preserve:['old']}}
const atoms=[person,{id:'shared 1',kind:'episode',scope:'self',text:'完整副本'.repeat(1400),raw:'内嵌正文'.repeat(6100),createdAt:now},
  {id:'shared:1',kind:'episode',scope:'her',chatKey:'group:51',source:{scope:'her',chatKey:'group:51'},text:'同名旁路文件',createdAt:now},
  {id:'unknown',kind:'memory',text:'来路不清',createdAt:now,source:{mystery:1}},
  {id:'dupname',kind:'person',title:'其他人',scope:'self',aliases:['旧称11'],text:'另一张卡',createdAt:now},
  {id:'p-hidden',kind:'person',title:'霓虹',scope:'her',source:{scope:'self'},createdAt:now}]
const initial={version:1,custom:{carryOver:true},atoms,tombstones:['retired'],relations:[{from:'p-one',to:'shared 1',kind:'reference',weight:0.35,note:'关系'.repeat(561),custom:'kept'}]}
mkdirSync(store.ROOT,{recursive:true});writeFileSync(store.STORE_PATH,JSON.stringify(initial))
for(const [name,body] of Object.entries({'raw/shared_1.txt':'来源不明的旧旁路原话','journal/desk.jsonl':'{"turn":1}\n','knowledge/self/store.json':JSON.stringify({version:1,docs:[{id:'demo',title:'条目',versions:[{version:1,body:'版本一'},{version:2,body:'版本二'}]}]}),'session-chat.json':'{}'})){
  mkdirSync(join(store.ROOT,name,'..'),{recursive:true});writeFileSync(join(store.ROOT,name),body)
}
const before=digest(store.ROOT),prior=join(home,'回退副本 backup')
cpSync(store.ROOT,prior,{recursive:true,errorOnExist:true,force:false});assert.deepEqual(digest(prior),before)
const scan=inspectCopy(store.STORE_PATH)
assert.equal(scan.review,true);assert.equal(scan.issues.unconfirmed,2);assert.equal(scan.issues.ambiguousPersonNames,1);assert.equal(scan.issues.legacyFileCollisions,1)
assert.doesNotMatch(JSON.stringify(scan),/霓虹|旧称|group:|p-one/);assert.deepEqual(digest(store.ROOT),before)
assert.throws(()=>inspectCopy('./orbit.json'),/absolute-local-copy/)
assert.equal(store.getAtom('shared:1').raw,undefined);assert.equal(store.getAtom('shared 1').raw,atoms[1].raw)
assert.equal(visibleTo(store.getAtom('unknown'),viewer),false)
assert.equal(visibleTo(store.getAtom('p-hidden'),viewer),false)
assert.equal(resolvePerson({viewer,name:'旧称11'}).status,'ambiguous')
assert.equal(resolvePerson({viewer,name:'旧称10'}).atom.id,person.id)
const result=writePersonRecord({viewer,id:person.id,name:'新称',note:'刚添加的内容',impression:'新印象',stamp:'TEST',touch:false})
assert.equal(result.ok,true)
// Another writer commits between preparation and lock acquisition.
const competing=structuredClone(initial)
competing.atoms[0].text+='\n来自另一写者的追加'; competing.atoms[0].aliases.push('并行称呼')
writeFileSync(store.STORE_PATH,JSON.stringify(competing));assert.ok(store.saveNow())
const updated=JSON.parse(readFileSync(store.STORE_PATH))
assert.equal(updated.atoms[0].text,competing.atoms[0].text+'\n'+result.line)
assert.deepEqual(updated.atoms[0].aliases,[...competing.atoms[0].aliases,'新称'])
for(const field of ['createdAt','id','uses','usage','extra','title'])assert.deepEqual(updated.atoms[0][field],person[field])
assert.deepEqual(updated.atoms.slice(1),atoms.slice(1));assert.deepEqual(updated.relations,initial.relations)
assert.deepEqual(updated.tombstones,initial.tombstones);assert.deepEqual(updated.custom,initial.custom)
for(const [k,v] of Object.entries(before))if(k!=='orbit.json')assert.equal(hash(readFileSync(join(store.ROOT,k))),v)
assert.ok(store.insertAtom({id:'new',kind:'episode',scope:'self',raw:'新增原话',text:'新增记录',createdAt:now}))
assert.ok(store.saveNow());assert.equal(store.removeAtom('new'),true);assert.ok(store.isRemoved('new'))
assert.equal(store.insertAtom({id:'new',kind:'episode',scope:'self'}),null)
const incident=join(home,'保留现场');cpSync(store.ROOT,incident,{recursive:true,errorOnExist:true,force:false});assert.deepEqual(digest(incident),digest(store.ROOT))
const recovered=join(home,'恢复演练');cpSync(prior,recovered,{recursive:true,errorOnExist:true,force:false});assert.deepEqual(digest(recovered),before)
assert.equal(inspectCopy(join(recovered,'orbit.json')).sha256,scan.sha256)
for(const bad of ['{',JSON.stringify({...initial,atoms:[...initial.atoms,person]}),JSON.stringify({...initial,relations:{}}),JSON.stringify({...initial,tombstones:[person.id]})]){
  writeFileSync(store.STORE_PATH,bad);assert.equal(store.listAtoms().length,0)
  assert.equal(store.insertAtom({id:'blocked',scope:'self',kind:'memory'}),null)
  assert.equal(readFileSync(store.STORE_PATH,'utf8'),bad)
}
console.log('PASS preservation: preflight, long notes, 12 aliases, concurrent append, raw collisions, old fields and edges, tombstones, corrupt data stop, independent copy restore with SHA-256')
