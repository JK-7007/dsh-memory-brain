// Independent worker for recovery/exchange multiprocess tests. It never
// touches production paths: the parent passes an isolated DSH_HOME and target
// checkout. Workers announce readiness and wait for one "go" message so N
// processes can race at the same public API boundary.
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const mode = process.argv[2]
const targetRoot = process.env.GREEN_TARGET_ROOT
const send = (message) => {
  if (typeof process.send === 'function') process.send(message)
  else process.stdout.write(JSON.stringify(message) + '\n')
}
const wait = () => new Promise((resolve) => {
  process.once('message', (message) => resolve(message))
})
const serializeError = (error) => ({
  name: error?.name ?? 'Error',
  message: String(error?.message ?? error),
  ...(error?.code ? { code: error.code } : {}),
})

if (!targetRoot || !mode) {
  send({ type: 'fatal', message: 'worker target/mode missing' })
  process.exitCode = 2
} else {
  try {
    // A deferred rejection is reported to the parent instead of disappearing.
    if (mode === 'hold-lease') {
      const { withFileLease } = await import(pathToFileURL(join(targetRoot, 'lib', 'orbit', 'file-transaction.js')).href)
      const file = process.env.GREEN_LOCK_FILE
      let entered = false
      await withFileLease(file, async () => {
        entered = true
        send({ type: 'ready', pid: process.pid })
        await wait()
      }, { waitMs: 2000 })
      send({ type: 'result', pid: process.pid, entered, value: true })
    } else if (mode === 'heart-record') {
      const history = await import(pathToFileURL(join(targetRoot, 'lib', 'orbit', 'heart-history.js')).href)
      const scope = process.env.GREEN_SCOPE || 'self'
      const heart = JSON.parse(process.env.GREEN_HEART || '{}')
      const now = Number(process.env.GREEN_NOW)
      send({ type: 'ready', pid: process.pid })
      await wait()
      let value
      let threw = null
      try { value = history.recordSample(scope, heart, now) } catch (error) { threw = serializeError(error) }
      send({ type: 'result', pid: process.pid, value, threw })
    } else if (mode === 'heart-prune') {
      const history = await import(pathToFileURL(join(targetRoot, 'lib', 'orbit', 'heart-history.js')).href)
      const now = Number(process.env.GREEN_NOW)
      const keep = Object.hasOwn(process.env, 'GREEN_KEEP_DAYS') ? { keepDays: JSON.parse(process.env.GREEN_KEEP_DAYS) } : {}
      send({ type: 'ready', pid: process.pid })
      await wait()
      let value
      let threw = null
      try { value = history.pruneHistory(now, keep) } catch (error) { threw = serializeError(error) }
      send({ type: 'result', pid: process.pid, value, threw })
    } else if (mode === 'outbox-write') {
      const exchange = await import(pathToFileURL(join(targetRoot, 'lib', 'orbit', 'exchange-inbox.js')).href)
      const root = process.env.GREEN_ROOT
      const dir = process.env.GREEN_DIR
      const key = process.env.GREEN_KEY
      const payload = JSON.parse(process.env.GREEN_PAYLOAD)
      send({ type: 'ready', pid: process.pid })
      await wait()
      let value
      let threw = null
      try { value = exchange.writeOutboxBundle(root, dir, key, payload) } catch (error) { threw = serializeError(error) }
      send({ type: 'result', pid: process.pid, value, threw })
    } else if (mode === 'exchange-round') {
      const round = await import(pathToFileURL(join(targetRoot, 'lib', 'orbit', 'exchange-round.js')).href)
      const root = process.env.GREEN_ROOT
      const now = Number(process.env.GREEN_NOW)
      const limit = process.env.GREEN_LIMIT ? Number(process.env.GREEN_LIMIT) : undefined
      send({ type: 'ready', pid: process.pid })
      await wait()
      let value
      let threw = null
      try {
        value = round.runExchangeRound({ root, now, enabled: true, ...(limit === undefined ? {} : { limit }) })
      } catch (error) { threw = serializeError(error) }
      send({ type: 'result', pid: process.pid, value, threw })
    } else {
      send({ type: 'fatal', message: `unknown worker mode: ${mode}` })
      process.exitCode = 2
    }
  } catch (error) {
    send({ type: 'fatal', pid: process.pid, error: serializeError(error) })
    process.exitCode = 1
  }
}
