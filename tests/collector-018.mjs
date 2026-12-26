// Synthetic, in-memory coverage for the durable DSH turn/tool receipts consumed
// by turn-capture.js. No profile, database, journal or workspace file is read or
// written here; every id, message and command result below is invented.
import assert from 'node:assert/strict'
import { createTurnCollector } from '../dsh-memory-brain/lib/orbit/turn-capture.js'

const tests = []
const test = (name, fn) => tests.push({ name, fn })

function setup(turn = 1) {
  const collector = createTurnCollector()
  let nextSeq = 10
  let nextTime = 1_800_000_000_000
  let currentTurn = turn
  const log = []
  const emit = (type, data, override = {}) => {
    const event = { type, seq: nextSeq++, time: nextTime++, data, ...override }
    log.push(event)
    return collector.accept(event)
  }
  emit('turn/start', { turn })
  return {
    collector,
    emit,
    log,
    last: () => log.at(-1),
    get turn() { return currentTurn },
    startTurn(n) { currentTurn = n; return emit('turn/start', { turn: n }) },
  }
}

const call = (h, callId, name, args = '{"path":"SYNTHETIC_ONLY"}') => h.emit('tool/call', {
  turn: h.turn, step: 1, callId, name, arguments: args,
})
const result = (h, callId, text, { isError = false, error, meta, onlySource = false } = {}) => h.emit('tool/result', {
  turn: h.turn,
  step: 1,
  message: {
    role: 'tool',
    source: { kind: 'tool', callId },
    ...(onlySource ? {} : { toolCallId: callId }),
    isError,
    content: [{ type: 'text', text }],
  },
  ...(error === undefined ? {} : { error }),
  ...(meta === undefined ? {} : { meta }),
})
const attempt = (h, finishKind, code) => h.emit('assistant/attempt', {
  turn: h.turn,
  step: 1,
  stream: [
    { type: 'chunk', time: 101, chunk: { type: 'reasoning-delta', delta: 'SYNTHETIC_REASONING' } },
    finishKind === null ? { type: 'chunk', time: 102, chunk: { type: 'usage', inputTokens: 1, outputTokens: 1 } } : {
      type: 'chunk',
      time: 102,
      chunk: {
        type: 'finish',
        reason: {
          kind: finishKind,
          failure: { message: 'SYNTHETIC_FAILURE_MESSAGE_NOT_FOR_LEDGER', code },
        },
      },
    },
  ],
})
const assistant = (h, text = '合成回复') => h.emit('assistant/message', {
  turn: h.turn, message: { content: [{ type: 'text', text }] },
})
const end = (h, reason) => h.emit('turn/end', { turn: h.turn, reason })
const failure = (kind, code) => ({ kind, error: { message: 'SYNTHETIC_FAILURE_MESSAGE_NOT_FOR_LEDGER', code } })
const codes = (rows) => (rows ?? []).map((row) => row.code)

function summary(out) {
  assert.equal(out?.type, 'end', 'expected a completed turn')
  return {
    incidents: out.buffer.incidents ?? [],
    calls: out.buffer.calls,
    errors: out.buffer.errors,
  }
}

test('meta.exitCode: nonzero fails, zero is success unless an independent error says otherwise', () => {
  const h = setup()
  call(h, 'negative', 'bash')
  result(h, 'negative', 'synthetic failure', { isError: true, meta: { exitCode: -7 }, error: { name: 'SyntheticError', code: 'E_REAL' } })
  call(h, 'zero-error', 'bash')
  result(h, 'zero-error', 'synthetic failure', { isError: true, meta: { exitCode: 0 }, error: { name: 'SyntheticError', code: 'E_REAL_ZERO' } })
  call(h, 'zero-ok', 'pwsh')
  result(h, 'zero-ok', 'synthetic success', { meta: { exitCode: 0 } })
  assistant(h)
  const { incidents, calls, errors } = summary(end(h, { kind: 'completed' }))
  assert.deepEqual(codes(incidents), ['EXIT_-7', 'E_REAL_ZERO'])
  assert.deepEqual(calls.map((c) => c.ok), [false, false, true])
  assert.equal(errors, 2)
})

test('real pwsh failure shape: isError=false, meta only cwd, explicit trailing exit marker; later independent call verifies retry', () => {
  const h = setup()
  call(h, 'pwsh-fail', 'pwsh', '{"command":"synthetic"}')
  result(h, 'pwsh-fail', 'x'.repeat(6000) + '\n[exit code: 3]\r\n', { meta: { cwd: 'C:\\SYNTHETIC_ONLY' } })
  const firstResultSeq = h.last().seq
  call(h, 'pwsh-ok', 'pwsh', '{"command":"synthetic retry"}')
  result(h, 'pwsh-ok', 'synthetic success\n', { meta: { cwd: 'C:\\SYNTHETIC_ONLY' } })
  assistant(h)
  const { incidents, calls, errors } = summary(end(h, { kind: 'completed' }))
  assert.equal(errors, 1)
  assert.deepEqual(codes(incidents), ['EXIT_3'])
  assert.equal(incidents[0].seq, firstResultSeq)
  assert.equal(incidents[0].laterSuccess, true)
  assert.deepEqual(calls.map((c) => c.ok), [false, true])
})

test('plain text is not guessed: trailing marker only, shell tools only, explicit failure receipts still count', () => {
  const h = setup()
  call(h, 'mid-marker', 'bash')
  result(h, 'mid-marker', '[exit code: 7]\nmore prose')
  call(h, 'not-shell', 'read')
  result(h, 'not-shell', 'file body\n[exit code: 8]')
  call(h, 'prose', 'bash')
  result(h, 'prose', '命令返回 error，exit code 11，失败；但没有宿主状态标记')
  call(h, 'fetch-error', 'web_fetch')
  result(h, 'fetch-error', 'synthetic transport failure', { isError: true, error: { name: 'SyntheticError', code: 'E_FETCH' } })
  call(h, 'spawn-error', 'bash')
  result(h, 'spawn-error', 'Error: synthetic spawn failure', { isError: true, error: { name: 'SyntheticError', code: 'E_SPAWN' } })
  call(h, 'lookalike-code', 'bash')
  result(h, 'lookalike-code', 'synthetic', { isError: true, error: { name: 'SyntheticError', code: 'ABORTED_BUDGET' } })
  call(h, 'approval-rejected', 'edit')
  result(h, 'approval-rejected', 'synthetic approval denial', { isError: true, error: { name: 'ApprovalError', code: 'APPROVAL_REJECTED' } })
  assistant(h)
  const { incidents, calls, errors } = summary(end(h, { kind: 'completed' }))
  assert.deepEqual(codes(incidents), ['E_FETCH', 'E_SPAWN', 'ABORTED_BUDGET', 'APPROVAL_REJECTED'])
  assert.deepEqual(calls.map((c) => c.ok), [true, true, true, false, false, false, false])
  assert.equal(errors, 4)
})

test('terminal marker: start-of-output form and missing code fallback; no raw error text reaches incidents', () => {
  const one = setup()
  call(one, 'start-marker', 'job_output')
  result(one, 'start-marker', '[exit code: 4]   \n')
  call(one, 'secret-code', 'bash')
  result(one, 'secret-code', 'synthetic failure', { isError: true, error: { name: 'SyntheticError', code: 'sk-SYNTHETIC-SECRET', message: 'DO_NOT_STORE_THIS_TEXT' } })
  assistant(one)
  const finished = summary(end(one, { kind: 'completed' }))
  assert.deepEqual(codes(finished.incidents), ['EXIT_4', 'ERROR'])
  assert.equal(JSON.stringify(finished.incidents).includes('DO_NOT_STORE'), false)
  assert.equal(JSON.stringify(finished.incidents).includes('sk-SYNTHETIC'), false)
})

test('every canonical cancellation code marks the call not-ok without adding a failure incident', () => {
  const h = setup()
  const cancelled = [
    'ABORT', 'ABORT_ERR', 'ABORTED', 'ABORTED_BEFORE_DISPATCH',
    'CANCEL', 'CANCELED', 'CANCELLED', 'APPROVAL_CANCELLED',
    'TOOL_ABORTED', 'TOOL_CANCELED', 'TOOL_CANCELLED',
    'USER_ABORTED', 'USER_CANCELED', 'USER_CANCELLED',
    'aborted_before_dispatch',
  ]
  for (const [index, code] of cancelled.entries()) {
    const id = `cancelled-${index}`
    call(h, id, index % 2 ? 'web_fetch' : 'bash')
    result(h, id, 'synthetic cancellation', { isError: true, error: { name: 'AbortError', code } })
  }
  assistant(h)
  const { incidents, calls, errors } = summary(end(h, { kind: 'completed' }))
  assert.equal(incidents.length, 0)
  assert.equal(errors, 0)
  assert.equal(calls.length, cancelled.length)
  assert.ok(calls.every((c) => c.ok === false), 'a cancelled call is not a successful invocation')
})

test('same call replay: identical event and same callId with fresh seq are ignored; duplicate success cannot erase failure', () => {
  const h = setup()
  call(h, 'call-a', 'bash')
  result(h, 'call-a', 'synthetic failure', { isError: true, error: { name: 'SyntheticError', code: 'E_A' }, onlySource: true })
  const failureEvent = h.last()
  assert.equal(h.collector.accept(failureEvent), null)
  result(h, 'call-a', 'synthetic replay as success')
  result(h, 'call-a', 'synthetic replay as another failure', { isError: true, error: { name: 'SyntheticError', code: 'E_B' } })
  call(h, 'call-b', 'pwsh')
  result(h, 'call-b', 'synthetic success')
  result(h, 'call-b', 'synthetic duplicate failure', { isError: true, error: { name: 'SyntheticError', code: 'E_C' } })
  assistant(h)
  const { incidents, calls, errors } = summary(end(h, { kind: 'completed' }))
  assert.deepEqual(codes(incidents), ['E_A'])
  assert.equal(errors, 1)
  assert.deepEqual(calls.map((c) => c.ok), [false, true])
  assert.equal(incidents[0].seq, failureEvent.seq)
  assert.equal(incidents[0].laterSuccess, undefined)
})

test('callId uniqueness is per turn; the same id in a new turn is a new receipt', () => {
  const h = setup()
  call(h, 'reused-id', 'bash')
  result(h, 'reused-id', 'synthetic failure', { isError: true, error: { name: 'SyntheticError', code: 'E_FIRST' } })
  assistant(h)
  assert.equal(summary(end(h, { kind: 'completed' })).errors, 1)
  h.startTurn(2)
  call(h, 'reused-id', 'bash')
  result(h, 'reused-id', 'synthetic failure', { isError: true, error: { name: 'SyntheticError', code: 'E_SECOND' } })
  assistant(h)
  const second = summary(end(h, { kind: 'completed' }))
  assert.deepEqual(codes(second.incidents), ['E_SECOND'])
  assert.equal(second.errors, 1)
})

test('parallel calls: a success is not a retry when its call started before the failure receipt', () => {
  for (const failingIsFirstStarted of [true, false]) {
    const h = setup()
    const first = failingIsFirstStarted ? 'failing' : 'succeeding'
    const second = failingIsFirstStarted ? 'succeeding' : 'failing'
    call(h, first, 'pwsh')
    call(h, second, 'pwsh')
    if (failingIsFirstStarted) {
      result(h, 'failing', 'synthetic failure', { isError: true, meta: { exitCode: 2 }, error: { name: 'SyntheticError', code: 'E_SYNTH' } })
      result(h, 'succeeding', 'synthetic success')
    } else {
      result(h, 'succeeding', 'synthetic success')
      result(h, 'failing', 'synthetic failure', { isError: true, meta: { exitCode: 2 }, error: { name: 'SyntheticError', code: 'E_SYNTH' } })
    }
    assistant(h)
    const { incidents, calls, errors } = summary(end(h, { kind: 'completed' }))
    assert.equal(errors, 1, `order flag ${failingIsFirstStarted}`)
    assert.deepEqual(codes(incidents), ['EXIT_2'])
    assert.equal(incidents[0].laterSuccess, undefined, `parallel success must not mark retry (${failingIsFirstStarted})`)
    assert.deepEqual(calls.map((c) => c.ok), failingIsFirstStarted ? [false, true] : [true, false])
  }
})

test('attempt error is recorded once at the attempt receipt and terminal error with the same code is only its closing receipt', () => {
  const h = setup()
  attempt(h, 'error', 'E_TIMEOUT')
  const attemptEvent = h.last()
  const out = end(h, failure('error', 'E_TIMEOUT'))
  assert.equal(out.type, 'incidents')
  assert.deepEqual(out.buffer.incidents, [{ seq: attemptEvent.seq, at: attemptEvent.time, kind: 'turn', name: 'turn', code: 'E_TIMEOUT' }])
})

test('each failed model attempt counts, including same-code retries, without counting the terminal receipt again', () => {
  const h = setup()
  attempt(h, 'error', 'E_TIMEOUT')
  const first = h.last()
  attempt(h, 'error', 'E_TIMEOUT')
  const second = h.last()
  const out = end(h, failure('error', 'E_TIMEOUT'))
  assert.equal(out.type, 'incidents')
  assert.deepEqual(out.buffer.incidents.map((row) => row.seq), [first.seq, second.seq])
  assert.deepEqual(codes(out.buffer.incidents), ['E_TIMEOUT', 'E_TIMEOUT'])
})

test('failed attempt followed by a successful message keeps the incident in a completed turn with the recovered text', () => {
  const h = setup()
  attempt(h, 'error', 'E_TIMEOUT')
  const attemptEvent = h.last()
  assistant(h, '合成重试成功')
  const out = end(h, { kind: 'completed' })
  const { incidents } = summary(out)
  assert.deepEqual(incidents, [{ seq: attemptEvent.seq, at: attemptEvent.time, kind: 'turn', name: 'turn', code: 'E_TIMEOUT' }])
  assert.deepEqual(out.buffer.assistant, ['合成重试成功'])
  assert.equal(out.buffer.errors, 0, 'a model-attempt incident is not a tool error')
})

test('a distinct terminal failure after a failed attempt is a second incident; missing attempt finish is not guessed', () => {
  const one = setup()
  attempt(one, 'error', 'E_ATTEMPT')
  const attemptEvent = one.last()
  const first = end(one, failure('error', 'E_TERMINAL'))
  assert.deepEqual(codes(first.buffer.incidents), ['E_ATTEMPT', 'E_TERMINAL'])
  assert.equal(first.buffer.incidents[0].seq, attemptEvent.seq)
  assert.equal(first.buffer.incidents[1].seq, one.last().seq)

  const two = setup()
  attempt(two, null, undefined)
  const missingFinish = two.last()
  const second = end(two, failure('error', 'E_ONLY_TERMINAL'))
  assert.equal(second.type, 'incidents')
  assert.deepEqual(second.buffer.incidents, [{ seq: two.last().seq, at: two.last().time, kind: 'turn', name: 'turn', code: 'E_ONLY_TERMINAL' }])
  assert.notEqual(second.buffer.incidents[0].seq, missingFinish.seq)
})

test('an unrecordable attempt receipt cannot suppress a later valid terminal failure', () => {
  const h = setup()
  h.emit('assistant/attempt', {
    turn: h.turn,
    stream: [{ type: 'chunk', chunk: { type: 'finish', reason: { kind: 'error', failure: { code: 'E_TERM', message: 'synthetic' } } } }],
  }, { seq: null })
  const out = end(h, failure('error', 'E_TERM'))
  assert.equal(out.type, 'incidents')
  assert.equal(out.buffer.incidents.length, 1)
  assert.equal(out.buffer.incidents[0].code, 'E_TERM')
  assert.equal(out.buffer.incidents[0].seq, h.last().seq)
})

test('in-band aborted finish with turn/end error is a real failed attempt, not caller cancellation', () => {
  const h = setup()
  attempt(h, 'aborted', 'ABORTED')
  const attemptEvent = h.last()
  const out = end(h, failure('error', 'ABORTED'))
  assert.equal(out.type, 'incidents')
  assert.deepEqual(out.buffer.incidents, [{ seq: attemptEvent.seq, at: attemptEvent.time, kind: 'turn', name: 'turn', code: 'ABORTED' }])
})

test('in-band aborted attempt then successful retry remains an incident; multiple aborted attempts each count', () => {
  const h = setup()
  attempt(h, 'aborted', 'ABORTED')
  const first = h.last()
  assistant(h, '合成重试成功')
  const out = end(h, { kind: 'completed' })
  assert.deepEqual(summary(out).incidents, [{ seq: first.seq, at: first.time, kind: 'turn', name: 'turn', code: 'ABORTED' }])
  assert.deepEqual(out.buffer.assistant, ['合成重试成功'])

  const retry = setup()
  attempt(retry, 'aborted', 'ABORTED')
  const one = retry.last()
  attempt(retry, 'aborted', 'STREAM_ABORTED')
  const two = retry.last()
  const closed = end(retry, failure('error', 'STREAM_ABORTED'))
  assert.equal(closed.type, 'incidents')
  assert.deepEqual(codes(closed.buffer.incidents), ['ABORTED', 'STREAM_ABORTED'])
  assert.deepEqual(closed.buffer.incidents.map((row) => row.seq), [one.seq, two.seq])
})

test('caller cancellation discards an aborted attempt receipt but preserves an earlier unambiguous failed attempt', () => {
  const pure = setup()
  attempt(pure, 'aborted', 'ABORTED')
  const outPure = end(pure, { kind: 'aborted', reason: { kind: 'user' } })
  assert.deepEqual(outPure.buffer.incidents, [{ seq: pure.last().seq, at: pure.last().time, kind: 'cancel', name: 'turn', code: 'USER_CANCELLED' }])

  const mixed = setup()
  attempt(mixed, 'error', 'E_TIMEOUT')
  const timedOut = mixed.last()
  attempt(mixed, 'aborted', 'ABORTED')
  const outMixed = end(mixed, { kind: 'aborted', reason: { kind: 'user' } })
  assert.deepEqual(codes(outMixed.buffer.incidents), ['E_TIMEOUT', 'USER_CANCELLED'])
  assert.deepEqual(outMixed.buffer.incidents.map((row) => row.kind), ['turn', 'cancel'])
  assert.equal(outMixed.buffer.incidents[0].seq, timedOut.seq)
  assert.equal(outMixed.buffer.incidents.some((row) => row.code === 'ABORTED'), false)
})

test('interrupted visible assistant message is not an attempt failure; user cancellation yields only the separate cancel receipt', () => {
  const h = setup()
  h.emit('assistant/message', {
    turn: h.turn,
    interrupted: true,
    message: { content: [{ type: 'text', text: 'SYNTHETIC_PARTIAL_REPLY' }] },
  })
  const out = end(h, { kind: 'aborted', reason: { kind: 'user' } })
  assert.equal(out.type, 'incidents')
  assert.deepEqual(out.buffer, { incidents: [{ seq: h.last().seq, at: h.last().time, kind: 'cancel', name: 'turn', code: 'USER_CANCELLED' }] })
  assert.equal(JSON.stringify(out).includes('SYNTHETIC_PARTIAL_REPLY'), false)
})

test('turn/end terminal reasons: completed and max-tokens capture, forked is not a failure, blocked/interrupted are turn incidents', () => {
  const completed = setup()
  assistant(completed, '合成正常回复')
  const ok = end(completed, { kind: 'completed' })
  assert.equal(ok.type, 'end')
  assert.deepEqual(ok.buffer.assistant, ['合成正常回复'])
  assert.equal(ok.buffer.incidents, undefined)

  const capped = setup()
  assistant(capped, '合成截断回复')
  const cap = end(capped, { kind: 'max-tokens' })
  assert.equal(cap.type, 'end')
  assert.deepEqual(cap.buffer.assistant, ['合成截断回复'])
  assert.equal(cap.buffer.incidents, undefined)

  const forked = setup()
  assert.equal(end(forked, { kind: 'forked' }), null)

  for (const kind of ['blocked', 'interrupted']) {
    const h = setup()
    const out = end(h, { kind })
    assert.equal(out.type, 'incidents')
    assert.deepEqual(out.buffer.incidents, [{ seq: h.last().seq, at: h.last().time, kind: 'turn', name: 'turn', code: kind.toUpperCase() }])
  }
})

test('turn/end error keeps only sanitized structured code; error reason ABORTED is not user cancellation', () => {
  const h = setup()
  const abortedError = end(h, failure('error', 'ABORTED'))
  assert.equal(abortedError.type, 'incidents')
  assert.deepEqual(codes(abortedError.buffer.incidents), ['ABORTED'])
  assert.equal(abortedError.buffer.incidents[0].kind, 'turn')

  for (const reason of [
    { kind: 'error' },
    { kind: 'error', error: { code: 'sk-SYNTHETIC-SECRET', message: 'DO_NOT_STORE_THIS_TEXT' } },
    { kind: 'error', error: { code: 500, message: 'DO_NOT_STORE_THIS_TEXT' } },
  ]) {
    const one = setup()
    const out = end(one, reason)
    assert.equal(out.type, 'incidents')
    assert.deepEqual(codes(out.buffer.incidents), ['ERROR'])
    assert.equal(JSON.stringify(out).includes('DO_NOT_STORE'), false)
    assert.equal(JSON.stringify(out).includes('sk-SYNTHETIC'), false)
  }
})

test('non-user aborted causes and unknown terminal kinds are neither user cancellation nor guessed failures', () => {
  for (const cause of [
    { kind: 'parent' },
    { kind: 'hook', reason: 'SYNTHETIC_HOOK_REASON' },
    { kind: 'disposed' },
    { kind: 'legacy' },
  ]) {
    const h = setup()
    attempt(h, 'aborted', 'ABORTED')
    assert.equal(end(h, { kind: 'aborted', reason: cause }), null)
  }
  const unknown = setup()
  assert.equal(end(unknown, { kind: 'synthetic-extension-reason' }), null)
})

let passed = 0
for (const { name, fn } of tests) {
  try {
    fn()
    passed++
    console.log(`PASS ${name}`)
  } catch (error) {
    console.error(`FAIL ${name}`)
    console.error(error?.stack ?? error)
    process.exitCode = 1
  }
}
console.log(`collector-018: ${passed}/${tests.length} passed`)
if (passed !== tests.length) process.exitCode = 1
