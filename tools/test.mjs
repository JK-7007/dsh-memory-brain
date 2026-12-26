// Run every suite in its own process. No npm install, real profile, QQ login or bridge needed.
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { Script } from 'node:vm'
import { inspectBundle } from './preflight.mjs'
const cwd = fileURLToPath(new URL('../', import.meta.url))
const summary = inspectBundle()
if (!summary.nodeOK) throw Error('Node.js >= 22.13.0 required')
console.log(summary.package, summary.version, process.version)
new Script(readFileSync(join(cwd, 'dsh-memory-brain/lib/client.js'), 'utf8'), {filename:'client.js'})
const suites = ['atlas-api','boundaries','derived','evidence','integration','knowledge','life','people','portable','preservation','projection']
suites.push('archive-018','archive-routes-018','writers-018','recovery-018','exchange-workers-018','exchange-guards-018',
  'failure-gates-018','failures-018','journal-gates-018','collector-018','calibration-cases','evidence-019','projects-019','project-startup-019','sheet-r3','atlas-reads')
const originalSuites=suites.length
suites.push('handoff-host-316b.test','handoff-accuracy')
const failed = []
for (const name of suites) {
  console.log(`\n--- ${name} ---`)
  const test = spawnSync(process.execPath, [`tests/${name}.mjs`,...(name==='evidence-019'?['--no-report']:[])], {
    cwd, stdio:'inherit', env:{ ...process.env, TZ:'Asia/Shanghai' }, timeout:120000
  })
  if (test.error) console.error(test.error.message)
  if (test.status !== 0) failed.push(name)
}
console.log(`Original: ${originalSuites-failed.filter(name=>suites.indexOf(name)<originalSuites).length}/${originalSuites} passed`)
console.log(`Suites: ${suites.length-failed.length}/${suites.length} passed`)
if (failed.length) { console.error('Failed:', failed.join(', ')); process.exitCode=1 }
