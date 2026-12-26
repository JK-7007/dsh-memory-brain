import {store,mod,home,baseline} from './isolate.mjs'
import assert from 'node:assert/strict'
import {existsSync,mkdirSync,writeFileSync,readFileSync,readdirSync} from 'node:fs'
import {join} from 'node:path'

// Synthetic fixtures only. isolate.mjs owns DSH_HOME and every scoped test directory.
if (baseline) {
  console.log('BASELINE portable: old hard-coded destinations are covered by the new assertions; no old machine data read.')
} else {
  const p = await mod('orbit/portable')
  const seed = await mod('orbit/seed')
  const spyFile=join(home,'stale-path-sentinel')
  writeFileSync(spyFile,'合成哨兵：不能被读取或删除')
  const initial = seed.syncSeeds(true)
  assert.equal(seed.syncSeeds(true).skipped,'import-disabled')
  assert.equal(initial.documents, 0); assert.equal(initial.memories, 0)
  assert.equal(initial.skipped,'import-disabled'); assert.equal(store.listAtoms().length,0)
  const soul = join(home,'outside-soul-md'), mnemon = join(home,'outside-mnemon'), bridge = join(process.env.QQ_BRIDGE_ROOT)
  mkdirSync(join(soul,'memory','topics'),{recursive:true}); mkdirSync(join(soul,'personas'),{recursive:true})
  mkdirSync(join(mnemon,'documents','active'),{recursive:true}); mkdirSync(join(mnemon,'runtime'),{recursive:true}); mkdirSync(join(mnemon,'roles'),{recursive:true})
  mkdirSync(join(bridge,'state'),{recursive:true})
  writeFileSync(join(soul,'memory','core.md'),'合成人格核心内容'); writeFileSync(join(soul,'memory','topics','one.md'),'合成话题内容'); writeFileSync(join(soul,'memory','global.md'),'## 合成全局\n'+'段落'.repeat(30))
  writeFileSync(join(soul,'personas','persona.md'),'合成人格卡')
  writeFileSync(join(mnemon,'documents','index.json'),JSON.stringify({documents:[{id:'doc-one',title:'合成文档',filename:'one.md',status:'active'}]}))
  writeFileSync(join(mnemon,'documents','active','one.md'),'合成文档正文')
  writeFileSync(join(mnemon,'runtime','memories.json'),JSON.stringify({entries:[{target:'memory',content:'合成事件正文'},{target:'user',content:'合成偏好'}]}))
  writeFileSync(join(mnemon,'roles','other.md'),'合成角色')
  writeFileSync(join(home,'soul-md-isolation-sentinel'),'sentinel')
  process.env.DSH_HOME = home
  const before = store.listAtoms().length
  assert.equal(seed.syncSeeds(true,{sources:[]}).created, 0); assert.equal(store.listAtoms().length,before,'no external access by implicit old locations')
  process.env.MEMORY_BRAIN_IMPORT_SOURCES='mnemon,soul-md'; process.env.MNEMON_HOME = mnemon
  const one = seed.syncSeeds(true)
  assert.deepEqual({documents:one.documents,memories:one.memories,personas:one.personas}, {documents:1,memories:1,personas:1},'counts are candidates actually returned by enabled roots')
  assert.equal(store.listAtoms().some(a => a.scope === 'her' || a.source?.origin === 'qq-bridge/roles'),false)
  delete process.env.MNEMON_HOME; process.env.DSH_SOUL_ROOT = soul
  process.env.MEMORY_BRAIN_IMPORT_SOURCES='soul-md'
  const second=seed.syncSeeds(true)
  assert.equal(second.documents,0); assert.equal(second.memories,0)
  const synthetic=s=>'合成'+s+'记录'.repeat(6)
  writeFileSync(join(soul,'memory','core.md'),synthetic('核心')); writeFileSync(join(soul,'memory','topics','one.md'),synthetic('话题'))
  writeFileSync(join(soul,'personas','persona.md'),synthetic('卡'))
  const third=seed.syncSeeds(true)
  assert.equal(third.created,0)
  assert.equal(third.refreshed,2,'only the two changed self-owned persona cards refresh')
  // All helpers use isolated runtime roots, never the old absolute destinations.
  assert.equal(p.roomDir(),join(home,'房间 room')); assert.equal(p.heartHistoryDir(),join(home,'memory-brain'))
  assert.equal(p.heartSelfFile(),join(home,'memory-brain','heart-self.json')); assert.equal(p.heartFile(),join(home,'memory-brain','heart.json'))
  assert.equal(p.exportDir(),null); assert.equal(p.bridgeEnabled({}),false)
  assert.deepEqual(p.importSources({DSH_HOME:home}),new Set())
  assert.equal(p.importSources(process.env).size,1)
  assert.ok(p.isPlainFilename('合成角色.md')); assert.equal(p.isPlainFilename('../合成角色.md'),false); assert.equal(p.isPlainFilename('C:\\合成.md'),false)
  delete process.env.MEMORY_BRAIN_IMPORT_SOURCES; delete process.env.DSH_SOUL_ROOT; delete process.env.MNEMON_HOME
  assert.equal(p.bridgeEnabled(), false)
  assert.equal(seed.syncSeeds(true).skipped,'import-disabled')
  assert.equal(existsSync(join(home,'.dsh')),false)

  // A changed whitelist may use previously imported self-owned atoms; it must never probe other roots.
  process.env.MEMORY_BRAIN_IMPORT_SOURCES='mnemon'; const rootsBefore=seed.syncSeeds(true)
  process.env.MEMORY_BRAIN_IMPORT_SOURCES='soul-md'; delete process.env.DSH_SOUL_ROOT
  const noRoot=seed.syncSeeds(true); assert.equal(noRoot.created,0)
  delete process.env.MEMORY_BRAIN_IMPORT_SOURCES
  process.env.MEMORY_BRAIN_IMPORT_SOURCES='mnemon,soul-md,bridge'
  assert.equal(p.bridgeEnabled(),true)
  assert.deepEqual([...p.importRoots(process.env).keys()],['bridge'])
  process.env.MNEMON_HOME=mnemon
  assert.deepEqual([...p.importRoots(process.env).keys()].sort(),['bridge','mnemon'])
  process.env.MEMORY_BRAIN_IMPORT_SOURCES='MNEMON,unknown'
  assert.deepEqual([...p.importRoots(process.env).keys()],['mnemon'])
  delete process.env.QQ_BRIDGE_ROOT
  assert.equal(p.bridgeEnabled(),false)
  process.env.QQ_BRIDGE_ROOT=join(bridge,'bridge-fixture')
  delete process.env.MNEMON_HOME; delete process.env.MEMORY_BRAIN_IMPORT_SOURCES
  assert.equal(p.bridgeEnabled(),false)
  process.env.MEMORY_BRAIN_IMPORT_SOURCES='bridge'
  assert.equal(p.bridgeEnabled(),true)
  const bridgeRoot=process.env.QQ_BRIDGE_ROOT
  mkdirSync(join(bridgeRoot,'roles'),{recursive:true})
  writeFileSync(join(bridgeRoot,'roles','合成角色.md'),synthetic('角色'))
  mkdirSync(join(bridgeRoot,'state'),{recursive:true})
  writeFileSync(join(bridgeRoot,'state','current-role.json'),JSON.stringify({role:'合成角色.md'}))
  delete process.env.MEMORY_BRAIN_ROLE_CHAT_KEY
  const explicitRole=seed.syncSeeds(true)
  assert.equal(explicitRole.created,0,'an unassigned role card is skipped')
  assert.equal(explicitRole.personas,0)
  assert.equal(store.listAtoms().some(a=>a.source?.origin==='qq-bridge/roles'),false)
  process.env.MEMORY_BRAIN_ROLE_CHAT_KEY='private:not-a-number'
  assert.equal(seed.syncSeeds(true).created,0,'a malformed chat key is skipped')
  for (const [chatKey,at] of [['private:10001',101],['group:20002',202]]) {
    process.env.MEMORY_BRAIN_ROLE_CHAT_KEY=chatKey
    const importedRole=seed.syncSeeds(true)
    assert.equal(importedRole.created,1)
    assert.equal(importedRole.personas,1)
    const roleAtom=store.listAtoms().find(a=>a.kind==='persona' && a.source?.role==='合成角色' && a.chatKey===chatKey)
    assert.ok(roleAtom)
    assert.equal(roleAtom.scope,'her'); assert.equal(roleAtom.source.scope,'her'); assert.equal(roleAtom.source.chatKey,chatKey)
    assert.ok(roleAtom.id.startsWith('persona:her:role:'+chatKey+':'))
    assert.equal(importedRole.created+at,at+1)
  }
  process.env.MEMORY_BRAIN_ROLE_CHAT_KEY='private:10001'
  const repeatedRole=seed.syncSeeds(true)
  assert.equal(repeatedRole.created,0)
  assert.equal(repeatedRole.refreshed,0)
  const roleCards=store.listAtoms().filter(a=>a.kind==='persona' && a.source?.role==='合成角色')
  assert.equal(roleCards.length,2)
  assert.notEqual(roleCards[0].id,roleCards[1].id)
  for (const filename of ['../outside.md','..\\outside.md','合成角色/evil.md','C:evil.md']) {
    writeFileSync(join(mnemon,'documents','index.json'),JSON.stringify({documents:[{id:'bad',title:'非法',filename}]}))
    assert.equal(p.isPlainFilename(filename),false)
  }
  writeFileSync(join(bridgeRoot,'state','current-role.json'),JSON.stringify({role:'../outside.md'}))
  assert.equal(seed.syncSeeds(true).created,0)
  assert.equal(existsSync(join(bridgeRoot,'outside.md')),false)

  // The synthetic bridge card is covered by optional-root tests; persistence must satisfy scope policy too.
  // Fresh rooms and heart history resolve inside DSH_HOME when no explicit override is given.
  delete process.env.DSH_ROOM_DIR; delete process.env.MEMORY_BRAIN_DATA_DIR
  const room = await mod('orbit/room')
  assert.equal(p.roomDir(),join(home,'room'))
  room.touchSelf('合成活动','🙂')
  const rooms = join(home,'room','state.json')
  for (let i=0; i<40 && !existsSync(rooms); i++) await new Promise(r=>setTimeout(r,25))
  assert.deepEqual(JSON.parse(readFileSync(rooms,'utf8')).members.self.doing,'合成活动')
  assert.equal(existsSync(join(home,'房间 room','state.json')),false)
  const history = await mod('orbit/heart-history')
  assert.equal(history.historyPath('self'),join(home,'memory-brain','heart-history-self.jsonl'))
  assert.ok(history.recordSample('self',{mode:'calm',blame:0,drives:{}},100000000))
  assert.equal(history.readHistory('self',7,100000000).length,1)
  assert.equal(existsSync(join(home,'memory-brain','heart-history-self.jsonl')),true)

  // Heart functions keep explicit file arguments, while omitted files stay out of cwd.
  const heart = await mod('orbit/heart')
  assert.equal(p.heartFile(),join(home,'memory-brain','heart.json'))
  const explicit=join(home,'explicit-heart.json')
  const state=heart.createHeart(1000); assert.ok(heart.saveHeart(state,explicit))
  assert.equal(heart.loadHeart(explicit,false).updatedAt,state.updatedAt)
  assert.equal(heart.loadHeart(undefined,false),null)
  assert.equal(existsSync(join(process.cwd(),'heart.json')),false)

  // Heart-self routes both touch and recovery through DSH_HOME, not cwd/user home.
  const selfHeart = await mod('orbit/heart-self')
  assert.equal(selfHeart.HEART_SELF_FILE,p.heartSelfFile())
  const touched=selfHeart.touchSelfHeart('合成测试夸奖',5000)
  assert.ok(touched); assert.equal(existsSync(selfHeart.HEART_SELF_FILE),true)
  assert.equal(selfHeart.readSelfHeart(true).self,true)
  const recovery=selfHeart.readSelfHeart(true); assert.ok(recovery.updatedAt>0)
  assert.equal(p.heartFile({DSH_HOME:home,HEART_STATE:spyFile}),spyFile)
  assert.equal(p.heartSelfFile({DSH_HOME:home,MEMORY_BRAIN_SELF_HEART:spyFile}),spyFile)

  // Exchange is opt-in; its injectable root remains available for offline receipts.
  const exchange = await mod('orbit/exchange-round')
  const disabled=exchange.runExchangeRound({root:store.ROOT,now:1000})
  assert.equal(disabled.skipped,'exchange-disabled'); assert.equal(existsSync(join(store.ROOT,'exchange')),false)
  const root=join(home,'exchange-fixture'); mkdirSync(join(root,'exchange','inbox'),{recursive:true})
  writeFileSync(join(root,'exchange','inbox','fixture.json'),JSON.stringify({key:'fixture',dir:'qq->dsh',day:'1970-01-01',at:1000}))
  const simulated=exchange.runExchangeRound({root,now:1000,enabled:true})
  assert.equal(simulated.acknowledged,1); assert.equal(simulated.errors.length,0)
  assert.equal(simulated.lastInboxIndexOk,true,'receipt projection uses the explicit desktop viewer')
  const receipts=readFileSync(join(root,'exchange','receipts.jsonl'),'utf8').trim().split('\n').map(JSON.parse)
  assert.equal(receipts.at(-1).stage,'acknowledged'); assert.equal(receipts.at(-1).key,'fixture')
  const dedupe=exchange.runExchangeRound({root,now:1000,enabled:true})
  assert.equal(dedupe.taken,0); assert.equal(dedupe.acknowledged,0)
  // 018 口径变更：收件只认 qq->dsh。此样本混合坏方向与正确方向，坏方向只计
  // rejected、不写 acknowledged、不污染 errors；limit:1 仍只确认一个有效包。
  for(let i=0;i<60;i++) writeFileSync(join(root,'exchange','inbox',`filler-${i}.json`),JSON.stringify({key:`filler-${i}`,dir:'bad',day:'1970-01-01',at:1000,invalid:true}))
  writeFileSync(join(root,'exchange','inbox','wrong-direction.json'),JSON.stringify({key:'wrong-direction',dir:'dsh->qq',day:'1970-01-01',at:1000}))
  for(let i=0;i<2;i++) writeFileSync(join(root,'exchange','inbox',`z-bounded-${i}.json`),JSON.stringify({key:`z-bounded-${i}`,dir:'qq->dsh',day:'1970-01-01',at:2000+i}))
  const bounded=exchange.runExchangeRound({root,now:1000,enabled:true,limit:1})
  assert.equal(bounded.errors.length,0,'坏方向不能污染有效轮次')
  assert.ok(bounded.rejected>=61,'坏方向与坏包计入 rejected')
  assert.equal(bounded.taken,1,'limit:1 最多领取一个有效包')
  assert.equal(bounded.acknowledged,1,'正确方向在 limit:1 内完成一个')
  const boundedReceipts=readFileSync(join(root,'exchange','receipts.jsonl'),'utf8').trim().split('\n').map(JSON.parse)
  assert.equal(boundedReceipts.some(r=>r.key==='wrong-direction' && r.stage==='acknowledged'),false,'坏方向零 acknowledged 回执')
  assert.equal(boundedReceipts.filter(r=>r.key.startsWith('z-bounded-') && r.stage==='acknowledged').length,1)

  // Nightly never probes a hard-coded export directory. Explicit overrides and tasks still work.
  const nightly = await mod('orbit/nightly')
  const skipped=nightly.runNightly(5000)
  assert.equal(skipped.daily.skipped,'no-export-dir'); assert.equal(readdirSync(home).includes('未配置的导出目录'),false)
  const exportRoot=join(home,'export-fixture'); mkdirSync(exportRoot,{recursive:true})
  writeFileSync(join(exportRoot,'时间线.md'),'# 合成时间线\n'); writeFileSync(join(exportRoot,'长期记忆.md'),'# 合成长期\n')
  process.env.MEMORY_BRAIN_MEMORY_DIR=exportRoot
  process.env.MEMORY_BRAIN_EXPORT_CHAT_KEY='private:301'
  const nightlyNow=new Date(2026,11,16,23,5,0).getTime()
  const run=nightly.runNightly(nightlyNow,{ warm:()=>({errors:[]}), rollup:()=>({ok:true,name:'synthetic'}), flush:()=>true })
  assert.equal(run.daily.ok,true)
  assert.equal(run.warm.ok,true); assert.equal(run.rollup.ok,true)
  const exported=readFileSync(join(exportRoot,'时间线.md'),'utf8'); assert.ok(exported.includes('合成时间线'))
  const injected='合成注入日结'
  const injectedResult=nightly.runNightly(nightlyNow+86400000,{daily:()=>({ok:true,name:injected}),warm:()=>({errors:[]}),rollup:()=>({ok:true}),flush:()=>true})
  assert.equal(injectedResult.daily.name,injected)

  // Consolidated output uses the same explicit destination; promise hints follow the live store.
  const consolidated=await mod('orbit/consolidate')
  assert.equal((await mod('orbit/promise')).PROMISE_STORE_HINT,store.STORE_PATH)
  delete process.env.MEMORY_BRAIN_MEMORY_DIR
  assert.equal(consolidated.consolidateDay({now:nightlyNow}).skipped,'no-export-dir')
  assert.equal(existsSync(join(exportRoot,'consolidated.json')),false)
  assert.equal(p.exportDir({DSH_HOME:home, MEMORY_BRAIN_MEMORY_DIR:spyFile}),spyFile)
  assert.equal(readFileSync(spyFile,'utf8'),'合成哨兵：不能被读取或删除')
  console.log('PASS portable synthetic tests: default isolation, explicit import, rooms/history/heart, exchange receipts, export/nightly')
}
assert.equal(store.saveNow({allowIdle:true}),true)
