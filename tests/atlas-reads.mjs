// Exercise the actual per-mount coordinator and bounded network read in isolation.
// No browser, graphical simulation, real transport, profile or installed plugin.
import {readFileSync} from 'node:fs'
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {Script} from 'node:vm'
const src=readFileSync(process.argv[2]||new URL('../dsh-memory-brain/lib/client.js',import.meta.url),'utf8')
function between(a,b){const i=src.indexOf(a),j=src.indexOf(b,i+1);assert.ok(i>=0&&j>i,a);return src.slice(i,j)}
const helpers=between('function validGeneration(','function reviewDraft(')
const {createAtlasReadState:create,timedAtlasRead:read}=new Script(helpers+'\n;({createAtlasReadState,timedAtlasRead})').runInNewContext({AbortController,setTimeout,clearTimeout},{timeout:1000})
const effect=between('function SurveySurface(','function validGeneration(')
test('the overview uses the same build as the mounted atlas, not a layout version',()=>{
  const overview=between('function summaryPanel(n,home){','\n}')
  assert.equal(src.match(/\bvar BUILD\s*=\s*'([^']+)'/)?.[1],'atlas-019-r3-3.18')
  assert.match(effect,/'data-ms-build':BUILD/)
  assert.match(overview,/\$\{esc\(BUILD\)\}/)
  assert.doesNotMatch(overview,/经典\s+\d+\.\d+|atlas-019-r3-/)
  assert.match(src,/if\(!d\.tab\)inner=summaryPanel\(n,home\)/)
})
const deferred=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b});return {promise,resolve,reject}}

test('late success or error from a trace never replaces an authoritative read, in either order',async()=>{
  for(const late of [true,false])for(const error of [true,false]){
    const r=create(),a=r.beginTrace(),gate=new AbortController(),transport=deferred(),log=[]
    const p=read(gate.signal,()=>transport.promise,1000).then(x=>{if(r.current(a))log.push(x)},()=>{if(r.current(a))log.push('error')})
    r.hide();const b=r.beginFull()
    assert.ok(b.baseline&&r.current(b)&&r.busy);assert.equal(r.beginTrace(),null);assert.equal(r.beginFull(),null)
    const settle=async()=>{if(error)transport.reject(Error('stale'));else transport.resolve('revoked');await p}
    if(!late)await settle()
    if(r.current(b))log.push(await read(gate.signal,async()=>'fresh',1000))
    assert.ok(r.finishFull(b,true));assert.ok(!r.current(b)&&!r.baselinePending)
    if(late)await settle()
    assert.deepEqual(log,['fresh'])
  }
})
test('a full ticket belongs to one mount and can only finish once',()=>{
  const r=create(),other=create(),a=r.beginFull(),b=other.beginFull()
  assert.equal(a.epoch,b.epoch);assert.ok(!r.current(b)&&!other.current(a))
  assert.ok(!r.finishFull(b,true)&&!r.finishFull({...a},true)&&r.busy)
  r.hide();assert.ok(!r.current(a)&&r.finishFull(a,true)&&r.baselinePending)
  const next=r.beginFull();assert.ok(!r.finishFull(a,true)&&r.busy&&r.current(next))
  assert.ok(r.finishFull(next,false)&&r.baselinePending)
  r.dispose();assert.ok(!r.current(next)&&!r.busy&&!r.baselinePending)
  assert.equal(r.beginTrace(),null);assert.equal(r.beginFull(),null);assert.equal(r.resume(false,false,null,null,true),'wait')
  assert.ok(other.current(b));other.dispose()
})
test('QQ: show before aborted refresh finishes does not strand the next load',async()=>{
  for(const showFirst of [true,false]){
    const r=create(),ctrl=new AbortController(),a=r.beginFull()
    const old=read(ctrl.signal,()=>new Promise(()=>{}),1000)
    r.hide();ctrl.abort();assert.equal(r.resume(!showFirst,false,null,null,false),'wait')
    if(showFirst)assert.equal(r.beginFull(),null)
    await assert.rejects(old,/timeout/);assert.ok(!r.current(a)&&r.finishFull(a,false))
    if(!showFirst)assert.equal(r.resume(true,false,null,null,false),'wait')
    assert.equal(r.resume(false,false,null,null,false),'load')
    const b=r.beginFull();assert.ok(b.baseline&&r.current(b));assert.equal(r.resume(false,false,null,null,false),'wait')
    assert.ok(r.finishFull(b,true));assert.equal(r.resume(false,false,null,{},false),'wait')
  }
})
test('desktop: recheck old drawing, never auto-dismiss a held failure notice or install a hidden retry',()=>{
  const r=create();r.hide()
  assert.equal(r.resume(false,false,null,{},true),'refresh')
  assert.equal(r.resume(false,false,{},null,true),'wait')
  assert.equal(r.resume(false,false,null,null,true),'load')
  assert.equal(r.resume(false,true,null,null,true),'wait')
  const retry=r.beginFull();r.hide();assert.ok(!r.current(retry));assert.ok(r.finishFull(retry,true))
  assert.equal(r.resume(false,true,null,null,true),'wait');assert.ok(r.baselinePending)
  const second=r.beginFull();assert.ok(r.current(second)&&r.finishFull(second,true));assert.ok(!r.baselinePending)
  const a=r.beginTrace(),b=r.beginTrace();assert.ok(r.current(b)&&!r.current(a));r.dispose();assert.ok(!r.current(b))
})
test('effect: poll/full/retry/load and visibility hooks use the same coordinator',()=>{
  assert.equal((effect.match(/const reads=createAtlasReadState\(\)/g)||[]).length,1)
  assert.equal((effect.match(/const ticket=reads\.beginFull\(\);if\(!ticket\)return/g)||[]).length,3)
  assert.equal((effect.match(/reads\.finishFull\(ticket,applied\)/g)||[]).length,3)
  assert.equal((effect.match(/^ +resumeAfterRead\(\)$/gm)||[]).length,3)
  const full=between('async function refreshFull(owner,expectedStamp)','const schedulePoll=owner=>')
  const check='if(disposed||signal.aborted||drawing!==owner||!reads.current(ticket))return'
  assert.equal(full.split(check).length,3);assert.ok(full.indexOf(check)<full.indexOf('owner.update('))
  const poll=between('async function poll(){','// The notice stays in the open sheet.')
  assert.match(poll,/if\(reads\.busy\)\{schedulePoll\(owner\);return\}[\s\S]+reads\.beginTrace\(\)/)
  assert.equal(poll.split('if(!disposed&&!signal.aborted&&drawing===owner&&reads.current(ticket)){').length,3)
  assert.match(effect,/if\(hidden\)\{\s*deskStale=true\s*reads\.hide\(\)/)
  assert.match(effect,/if\(hidden\)\{\s*reads\.hide\(\)\s*initial\?\.abort\(\)/)
  assert.match(effect,/if\(!suspended&&!deskStale\)void loadAtlas\(\)/)
  assert.match(effect,/if\(disposed\)reads\.dispose\(\)/)
  assert.match(effect,/const action=reads\.resume\(false,holding,initial,drawing,true\)/)
  assert.match(effect,/if\(action==='refresh'\)void refreshFull\(drawing,null\)\s*else if\(action==='load'\)void loadAtlas\(\)/)
  assert.match(effect,/if\(!gate\.aborted&&holding&&reads\.current\(ticket\)\)\{install\(fresh,/)
})

// Test the same clipped polygons and one-decimal vertex strings as the client.
// Coordinates and labels are checked without a browser or an imitation DOM.
const geometry=between('function moodTargets(', 'function MoodSheet(')+between('function coord(i, r) { var a = 2 * Math.PI * i / 9','function poly(r)')
const {moodTargets,coord,pair}=new Script(geometry+';({moodTargets,coord,pair})').runInNewContext({},{timeout:1000})
function contains(poly,p){
  return poly.every(([x,y],i)=>{
    const [a,b]=poly[(i+1)%poly.length]
    return (a-x)*(p[1]-y)-(b-y)*(p[0]-x)>=-1e-6
  })
}
const printed=p=>pair(p).split(',').map(Number)
test('the real low and high score vertices remain clickable, not displaced towards the rim',()=>{
  for(let v=1;v<=100;v++)for(const values of [Array(9).fill(v),Array.from({length:9},(_,i)=>1+(v+i*23)%100)]){
    const targets=moodTargets(values,coord).map(c=>c.map(printed))
    assert.equal(targets.length,18)
    for(let i=0;i<18;i++){
      const point=printed(coord(i%9,i>=9?1.25:values[i]/100))
      assert.ok(targets[i].length>=3 && contains(targets[i],point),[v,i])
      assert.equal(targets.filter(c=>contains(c,point)).length,1,[v,i])
    }
  }
})
test('coincident zero scores split by axis; missing data never creates a fake zero',()=>{
  const zero=moodTargets(Array(9).fill(0),coord).map(c=>c.map(printed))
  for(let i=0;i<9;i++){
    const p=coord(i,.055)
    assert.equal(zero.filter(c=>contains(c,p)).length,1)
    assert.ok(contains(zero[i],p))
  }
  const missing=moodTargets(Array(9).fill(null),coord)
  assert.ok(missing.slice(0,9).every(p=>p===null))
  assert.ok(missing.slice(9).every((p,i)=>contains(p,coord(i,1.25))))
  const part=between('function MoodSheet(','var trendValues = days.map')
  const val=between('function value(obj, i) {\n        var raw = obj && obj[RADAR_AXES','function coord(i, r)')
  const readValue=new Script(val+';value').runInNewContext({RADAR_AXES:[['v']]},{timeout:1000})
  for(const v of [true,false,null,undefined,'',NaN,101,-1,Infinity,'52'])assert.equal(readValue({v},0),null)
  for(const v of [0,15,62.5,100])assert.equal(readValue({v},0),Math.round(v))
  assert.match(part,/targetShape\(i\), targetShape\(i \+ values\.length\)/)
  assert.doesNotMatch(part,/key: 'dot'|['"]lock[12]['"]/)
  assert.match(part,/timedAtlasRead\(controller\.signal,[\s\S]*?return response\.json\(\)[\s\S]*?15000\)[\s\S]*?json\.scope === props\.scope/)
  assert.match(part,/onKeyDown: function \(event\) \{ toggleFromKey\(active, event\) \}/)
  assert.match(src,/className: 'm-score'[\s\S]{1,600}toggleDim\(i\)/)
})
test('main paper chart uses the clipped cells, without changing its outline, grid or text',()=>{
  const part=between('function mood(){','function hideMenu()')
  assert.match(part,/const regions=moodTargets\(values,\(i,r\)=>vertex\(i,186\*r\),true\)/)
  assert.match(part,/hot\(i\)[\s\S]*hot\(i\+dims\.length\)/)
  assert.match(part,/poly\(prior\)[^\n]*stroke-dasharray="5 5"/)
  assert.doesNotMatch(part,/<circle|\$\{px-15\}/)
  const fn=between('const vertex=(i,r)=>[300+r*sin(i*TAU/9)','const poly=vals=>')
  const vertex=new Script(fn+';vertex').runInNewContext({sin:Math.sin,cos:Math.cos,TAU:2*Math.PI},{timeout:1000})
  const point=(i,r)=>vertex(i,186*r),fixed=p=>p.map(x=>Number(x.toFixed(2)))
  for(let v=0;v<=100;v++){
    const targets=moodTargets(Array(9).fill(v),point,true).map(c=>c.map(fixed))
    for(let i=0;i<18;i++){
      for(const shift of i<9?[0]:[-5,20]){
        const p=fixed(vertex(i%9,i<9?1.86*(v||4):236));p[1]+=shift
        assert.ok(contains(targets[i],p),[v,i,shift]);assert.equal(targets.filter(c=>contains(c,p)).length,1)
      }
    }
  }
})
