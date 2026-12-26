// 纯只读。与运行库完全分离：不导入 Host、store、会话、QQ 适配器或用户配置。
import { readFileSync, lstatSync, realpathSync } from 'node:fs'
import { resolve, dirname, join, isAbsolute } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'

const root=dirname(dirname(fileURLToPath(import.meta.url)))
const hash=b=>createHash('sha256').update(b).digest('hex')
const validKey=k=>typeof k==='string' && /^(private|group):[1-9]\d{0,19}$/.test(k)
const fail=code=>{throw new Error(code)}
function read(path,limit){
  try{
    const st=lstatSync(path)
    if(!st.isFile()||st.isSymbolicLink()||st.size>limit)fail('invalid-file')
    const buf=readFileSync(path)
    if(buf.length!==st.size)fail('unstable-file')
    return buf
  }catch{fail('read-regular-local-file')}
}
function parse(buf){try{return JSON.parse(buf.toString('utf8').replace(/^\uFEFF/,''))}catch{fail('invalid-json')}}
function local(path){
  if(typeof path!=='string'||!isAbsolute(path)||/^(?:\\\\|\/\/)/.test(path))fail('absolute-local-copy-required')
  const abs=resolve(path)
  if(realpathSync(abs)!==abs)fail('use-physical-path')
  return abs
}
export function inspectCopy(path){
  const file=local(path),bytes=read(file,256*1024*1024)
  const src=parse(bytes),payload=Array.isArray(src)?{atoms:src}:src
  if(!Array.isArray(payload?.atoms))fail('invalid-atoms')
  for(const key of ['relations','tombstones']) if(Object.hasOwn(payload,key)&&!Array.isArray(payload[key]))fail('invalid-collections')
  const mapPath=join(dirname(file),'session-chat.json')
  const hasMap=!!lstatSync(mapPath,{throwIfNoEntry:false})
  const mapBytes=hasMap?read(local(mapPath),8*1024*1024):null
  const map=hasMap?parse(mapBytes):{}
  if(!map||typeof map!=='object'||Array.isArray(map))fail('invalid-session-map')
  const atoms=payload.atoms,rels=payload.relations||[],tombs=payload.tombstones||[]
  const ids=new Set(),retired=new Set(),edges=new Set(),legacyNames=new Set(),personNames=new Map()
  const issues={invalidIds:0,duplicateIds:0,retiredIds:0,invalidRelations:0,danglingRelations:0,invalidMappings:0,unconfirmed:0,ambiguousPersonNames:0,legacyFileCollisions:0,invalidTimes:0}
  const counts={atoms:atoms.length,relations:rels.length,tombstones:tombs.length,declaredSelf:0,declaredQQ:0,persons:0,forgotten:0,mappedSessions:Object.keys(map).length}
  const legacy=id=>{const key=id.replace(/[^a-zA-Z0-9._-]+/g,'_').slice(0,120).toLowerCase();if(legacyNames.has(key))issues.legacyFileCollisions++;legacyNames.add(key)}
  for(const [k,v] of Object.entries(map))if(!k||!validKey(v))issues.invalidMappings++
  for(const id of tombs){if(typeof id!=='string'||!id||retired.has(id)){issues.invalidIds++;continue}retired.add(id);legacy(id)}
  for(const a of atoms){
    const id=a?.id
    if(typeof id!=='string'||!id){issues.invalidIds++;continue}
    if(ids.has(id))issues.duplicateIds++
    if(retired.has(id))issues.retiredIds++
    ids.add(id);legacy(id)
    if(a.forgotten)counts.forgotten++
    if(!Number.isFinite(a.createdAt)||a.createdAt<=0||!Number.isFinite(+new Date(a.createdAt)))issues.invalidTimes++
    const s=a.scope,src=a.source||{},key=a.chatKey||src.chatKey||''
    const fromId=/^ep:([^:]+):\d+$/.exec(id)?.[1]
    const sid=a.session||src.sessionId||fromId
    const bound=sid&&Object.hasOwn(map,sid)?map[sid]:''
    if(s==='self')counts.declaredSelf++
    if(s==='her')counts.declaredQQ++
    let review=!['self','her'].includes(s)||(src.scope!=null&&src.scope!==s)||(a.chatKey&&src.chatKey&&a.chatKey!==src.chatKey)||
      (src.sessionId&&src.sessionId!==sid)||(fromId&&fromId!==sid)||(sid&&typeof sid!=='string')||
      (src.originVersion!=null&&(src.originVersion!==16||src.originScope!==s))
    if(s==='self')review=review||key||bound!==''||src.inbound?.length||/^qq-bridge(?:\/|$)/.test(src.origin||'')||(sid&&src.originVersion!==16)||(!sid&&(src.origin==='memory_note'||(a.kind==='episode'&&src.kind==='episode')))
    if(s==='her')review=review||!validKey(key)||(sid&&bound!==key)
    if(review)issues.unconfirmed++
    if(a.kind==='person'){
      counts.persons++
      for(const alias of [a.title,...(Array.isArray(a.aliases)?a.aliases:[])]){
        if(typeof alias!=='string'||!alias.trim())continue
        const k=JSON.stringify([s,key,alias.trim().slice(0,40).toLowerCase()])
        const owners=personNames.get(k)||new Set();owners.add(id);personNames.set(k,owners)
      }
    }
  }
  issues.ambiguousPersonNames=[...personNames.values()].filter(v=>v.size>1).length
  for(const rel of rels){
    const a=rel?.from,b=rel?.to,k=JSON.stringify([a,b])
    if([a,b].some(id=>typeof id!=='string'||!id||id.length>200||retired.has(id))||a===b||edges.has(k))issues.invalidRelations++
    if(!ids.has(a)||!ids.has(b))issues.danglingRelations++
    edges.add(k)
  }
  if(!read(file,256*1024*1024).equals(bytes)||hasMap!==!!lstatSync(mapPath,{throwIfNoEntry:false})||(hasMap&&!read(mapPath,8*1024*1024).equals(mapBytes)))fail('snapshot-changed')
  return {shape:Array.isArray(src)?'legacy-array':'object',sha256:hash(bytes),mappingPresent:hasMap,counts,issues,review:!!(bytes[0]===0xef||Array.isArray(src)||Object.values(issues).some(Boolean))}
}
export function inspectBundle(dir=root){
  const pkg=join(dir,'dsh-memory-brain'),p=parse(read(join(pkg,'package.json'),128*1024))
  if(p.name!=='dsh-memory-brain'||p.version!=='0.1.9'||p.dsh?.bundle?.patch!=='./cordis.patch.yml'||p.engines?.dsh!=='^0.3.0-rc.2'||p.engines?.node!=='>=22.13.0')fail('unexpected-bundle')
  read(join(pkg,'lib/orbit/projects.js'),1024*1024)
  for(const name of ['lib/index.js','lib/client.js','lib/orbit/atlas.js','lib/orbit/failures.js','lib/orbit/debug-journal.js','lib/orbit/file-transaction.js','lib/orbit/archive-dispatch.js','lib/orbit/host-receipt.js','icon.svg','cordis.patch.yml','locale/zh.json','locale/en.json']){
    const data=read(join(pkg,name),4*1024*1024)
    if(!data.length||(name.endsWith('.json')&&!parse(data).meta?.title))fail('incomplete-bundle')
  }
  const [major,minor]=process.versions.node.split('.').map(Number)
  return {package:p.name,version:p.version,node:process.version,nodeOK:major>22||(major===22&&minor>=13),dshRange:p.engines.dsh,dshRuntime:'check-in-DSH',mode:'read-only',migration:false}
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  try{
    const args=process.argv.slice(2)
    if(args.length&&!(args.length===2&&args[0]==='--copy'))fail('usage')
    const summary=inspectBundle()
    if(args.length)summary.copy=inspectCopy(args[1])
    console.log(JSON.stringify(summary,null,2))
    if(!summary.nodeOK||summary.copy?.review)process.exitCode=2
  }catch(e){console.error('检查中止：请核对包结构、JSON 格式及本机离线副本路径。',/^[a-z-]+$/.test(e.message)?e.message:'read-failed');process.exitCode=1}
}
