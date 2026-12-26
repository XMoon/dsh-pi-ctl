import { afterEach, beforeEach, expect, test } from 'vitest'
import { once } from 'node:events'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { consumer } from './support/consumer.mjs'
import { canonicalCompact, waitState } from './support/compact-fixture.mjs'

let scene
beforeEach(() => { scene = consumer() })
afterEach(() => scene.close())

const waitAnyArgs = (ids, flags = [], globals = []) => [
  '--config', scene.config, '--json', ...globals, 'session', 'wait-any', ...ids, ...flags,
]
const runWaitAny = (ids, flags = [], env = {}) => scene.run(waitAnyArgs(ids, flags), env)
const plan = entries => ({ FIXTURE_WAIT_PLAN: JSON.stringify(entries) })
const methodsOf = calls => calls.map(row => row.method)
const waitArgs = calls => calls.filter(row => row.method === 'waitSession').map(row => row.args)

function expectSingleOwnedClose(calls) {
  const methods = methodsOf(calls)
  expect(methods.filter(method => method === 'attach')).toHaveLength(1)
  expect(methods.filter(method => method === 'close')).toHaveLength(1)
  expect(methods).not.toContain('openSession')
  expect(methods).not.toContain('cancel')
  expect(methods).not.toContain('stopJob')
}

async function withWaitAny(ids, flags, env, body) {
  const start = scene.calls().length
  const globals = env.DSH_HOME === undefined ? [] : ['--dsh-home', scene.dshHome]
  const child = scene.start(waitAnyArgs(ids, flags, globals), env)
  const exited = once(child, 'close')
  let stdout = ''
  let stderr = ''
  child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk })
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk })
  child.stdin.on('error', () => {})
  const calls = () => scene.calls().slice(start)
  const waitFor = async (description, find) => {
    const deadline = Date.now() + 4000
    for (;;) {
      const found = find(calls())
      if (found) return found
      if (child.exitCode !== null || child.signalCode !== null || Date.now() >= deadline) {
        throw Error(description + ': ' + JSON.stringify(calls()) + stdout + stderr)
      }
      await delay(10)
    }
  }
  const waitCall = predicate => waitFor('Expected call', list => list.find(predicate))
  const waitGate = name => waitCall(row => row.method === 'waitAny.gate' && row.args[0] === name)
  const gate = name => child.stdin.write(name + '\n')
  const interrupt = signal => scene.interrupt(child, signal)
  const finish = async () => {
    const [code, signal] = await Promise.race([
      exited,
      delay(4000, undefined, { ref: false }).then(() => {
        throw Error('wait-any did not settle: ' + JSON.stringify(calls()) + stdout + stderr)
      }),
    ])
    return { code, signal, stdout, stderr, calls: calls(), body: stdout.trim() ? JSON.parse(stdout) : undefined }
  }
  try {
    await body({ child, calls, waitFor, waitCall, waitGate, gate, interrupt, finish })
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    await exited
  }
}

test('wait-any interrupted during attach returns a zero-launch admission-bearing receipt without waitSession', async () => {
  for (const [signal, exit] of [['SIGINT', 130], ['SIGTERM', 143]]) {
    await withWaitAny(['one'], [], { FIXTURE_INTERACT: 'attach-pending' }, async api => {
      await api.waitCall(row => row.method === 'attach.alive')
      api.interrupt(signal)
      const result = await api.finish()
      expect(result.code, result.stderr).toBe(exit)
      expect(result.signal).toBeNull()
      expect(result.stderr).toBe('')
      expect(result.body).toEqual({
        kind: 'not-dispatched', code: 'CTL_INTERRUPTED', message: 'Interrupted before dispatch.',
        value: {
          items: [],
          admissionFailure: { kind: 'error', code: 'NATIVE_CLIENT_CLOSED', message: 'Attach aborted' },
        },
      })
      const methods = methodsOf(result.calls)
      expect(methods).toContain('attach.waiting')
      expect(methods).toContain('attach.aborted')
      expect(methods).not.toContain('waitSession')
      expect(methods).not.toContain('close')
    })
  }
}, 12_000)

test('wait-any interrupted during discovery settles the admission failure after unwind and attaches nothing', async () => {
  for (const [signal, exit] of [['SIGINT', 130], ['SIGTERM', 143]]) {
    await withWaitAny(['one'], [], { FIXTURE_BEFORE_ATTACH: 'pending' }, async api => {
      await api.waitCall(row => row.method === 'beforeAttach.waiting')
      api.interrupt(signal)
      await api.waitCall(row => row.method === 'beforeAttach.signal')
      api.gate('release')
      await api.waitCall(row => row.method === 'beforeAttach.released')
      const result = await api.finish()
      expect(result.code, result.stderr).toBe(exit)
      expect(result.signal).toBeNull()
      expect(result.body).toMatchObject({
        kind: 'not-dispatched', code: 'CTL_INTERRUPTED', message: 'Interrupted before dispatch.',
        value: { items: [], admissionFailure: { kind: 'error', code: 'CTL_FAILED' } },
      })
      expect(result.body.value.admissionFailure.message).toMatch(/abort/i)
      const methods = methodsOf(result.calls)
      expect(methods).toContain('beforeAttach.waiting')
      expect(methods).toContain('beforeAttach.signal')
      expect(methods).toContain('beforeAttach.released')
      expect(methods).not.toContain('attach')
      expect(methods).not.toContain('waitSession')
    })
  }
}, 12_000)

test('wait-any late-resolved attach after abort closes once without action and preserves the real admission failure', async () => {
  const previousHome = join(scene.root, 'previous-home')
  await withWaitAny(['one'], [], { FIXTURE_ATTACH: 'late-success', DSH_HOME: previousHome }, async api => {
    await api.waitCall(row => row.method === 'attach.alive')
    api.interrupt('SIGINT')
    const result = await api.finish()
    expect(result.code, result.stderr).toBe(130)
    expect(result.stderr).toBe('')
    expect(result.body).toMatchObject({
      kind: 'not-dispatched', code: 'CTL_INTERRUPTED', message: 'Interrupted before dispatch.',
      value: { items: [], admissionFailure: { kind: 'error', code: 'CTL_FAILED' } },
    })
    expect(result.body.value.admissionFailure.message).toMatch(/abort/i)
    const methods = methodsOf(result.calls)
    expect(methods.filter(method => method === 'close.attempt')).toHaveLength(1)
    expect(methods.filter(method => method === 'close')).toHaveLength(1)
    expect(methods).not.toContain('status')
    expect(methods).not.toContain('waitSession')
    expect(result.calls.find(row => row.method === 'close.attempt').args).toEqual([scene.dshHome])
    expect(result.calls.find(row => row.method === 'exit.dshHome').args).toEqual([previousHome])
  })
}, 8000)

test('wait-any late-resolved attach preserves cleanupFailure separately from its admission failure', async () => {
  const previousHome = join(scene.root, 'previous-home')
  await withWaitAny(['one'], [], { FIXTURE_ATTACH: 'late-cleanup-error', DSH_HOME: previousHome }, async api => {
    await api.waitCall(row => row.method === 'attach.alive')
    api.interrupt('SIGTERM')
    const result = await api.finish()
    expect(result.code, result.stderr).toBe(143)
    expect(result.signal).toBeNull()
    expect(result.body).toMatchObject({
      kind: 'not-dispatched', code: 'CTL_INTERRUPTED',
      value: { items: [], admissionFailure: { kind: 'error', code: 'CTL_FAILED' } },
    })
    const cleanupLine = result.stderr.split('\n').find(line => line.startsWith('Client cleanup failed: '))
    expect(cleanupLine, result.stderr).toBeDefined()
    expect(JSON.parse(cleanupLine.slice('Client cleanup failed: '.length)))
      .toMatchObject({ kind: 'error', code: 'CTL_FAILED', message: 'secret-sentinel' })
    const methods = methodsOf(result.calls)
    expect(methods.filter(method => method === 'close.attempt')).toHaveLength(1)
    expect(methods.filter(method => method === 'close')).toHaveLength(1)
    expect(methods).not.toContain('status')
    expect(methods).not.toContain('waitSession')
    expect(result.calls.find(row => row.method === 'exit.dshHome').args).toEqual([previousHome])
  })
}, 8000)

test('a launched wait-any retains SDK pre-dispatch failures and never infers Host dispatch', () => {
  const result = runWaitAny(['a', 'b', 'c'], [], plan({
    a: { failure: 'not-dispatched' },
    b: { failure: 'closed' },
    c: { failure: 'unavailable' },
  }))
  expect(result.status, result.stdout + result.stderr).toBe(4)
  const parsed = JSON.parse(result.stdout)
  expect(parsed).toMatchObject({
    kind: 'unavailable', code: 'CTL_WAIT_ANY_FAILED',
    value: { items: [
      { sessionId: 'a', disposition: 'completed', result: { kind: 'not-dispatched', code: 'NATIVE_READ_NOT_DISPATCHED' } },
      { sessionId: 'b', disposition: 'completed', result: { kind: 'closed', code: 'NATIVE_CLIENT_CLOSED' } },
      { sessionId: 'c', disposition: 'completed', result: { kind: 'unavailable', code: 'NATIVE_DISCONNECTED' } },
    ] },
  })
  expect(parsed.value.items).toHaveLength(3)
  expect(waitArgs(scene.calls()).map(args => args[0])).toEqual(['a', 'b', 'c'])
  expectSingleOwnedClose(scene.calls())
})

test('wait-any keeps an early failed target when a later target wins', async () => {
  await withWaitAny(['bad', 'good'], [], plan({
    bad: { failure: 'stale' },
    good: { gate: 'good', reason: 'idle' },
  }), async api => {
    await api.waitGate('good')
    api.gate('good')
    const result = await api.finish()
    expect(result.code, result.stderr).toBe(0)
    expect(result.body).toEqual({
      kind: 'ok',
      value: {
        sessionId: 'good', reason: 'idle',
        items: [
          { sessionId: 'bad', disposition: 'completed', result: { kind: 'stale', code: 'NATIVE_GENERATION_STALE', message: 'Wait generation expired.' } },
          { sessionId: 'good', disposition: 'completed', result: { kind: 'ok', value: {
            reason: 'idle', state: waitState, output: { records: [], truncated: true },
          } } },
        ],
      },
    })
    expectSingleOwnedClose(result.calls)
  })
}, 8000)

test('wait-any maps an input-required winner to exit 6 and an all-timeout batch to exit 5', () => {
  const required = runWaitAny(['one'], [], plan({ one: { reason: 'input-required' } }))
  expect(required.status, required.stdout + required.stderr).toBe(6)
  expect(JSON.parse(required.stdout)).toEqual({ kind: 'ok', value: {
    sessionId: 'one', reason: 'input-required',
    items: [{ sessionId: 'one', disposition: 'completed', result: { kind: 'ok', value: {
      reason: 'input-required', state: waitState, output: { records: [], truncated: true },
    } } }],
  } })
  const timeout = runWaitAny(['one', 'two'], [], plan({
    one: { reason: 'timeout' }, two: { reason: 'timeout' },
  }))
  expect(timeout.status, timeout.stdout + timeout.stderr).toBe(5)
  expect(JSON.parse(timeout.stdout)).toEqual({ kind: 'ok', value: {
    reason: 'timeout',
    items: ['one', 'two'].map(sessionId => ({
      sessionId, disposition: 'completed', result: { kind: 'ok', value: {
        reason: 'timeout', state: waitState, output: { records: [], truncated: true },
      } },
    })),
  } })
  expectSingleOwnedClose(scene.calls().slice(-4))
})

test('wait-any aggregates mixed failures and thrown targets as CTL_WAIT_ANY_FAILED with all items intact', () => {
  const mixed = runWaitAny(['ok', 'bad'], [], plan({
    ok: { reason: 'timeout' }, bad: { failure: 'unavailable' },
  }))
  expect(mixed.status).toBe(4)
  expect(JSON.parse(mixed.stdout)).toMatchObject({
    kind: 'unavailable', code: 'CTL_WAIT_ANY_FAILED',
    value: { items: [
      { sessionId: 'ok', disposition: 'completed', result: { kind: 'ok' } },
      { sessionId: 'bad', disposition: 'completed', result: { kind: 'unavailable', code: 'NATIVE_DISCONNECTED' } },
    ] },
  })
  const thrown = runWaitAny(['boom', 'other'], [], plan({
    boom: { throw: 'FIXTURE_WAIT_FAILED' }, other: { reason: 'timeout' },
  }))
  expect(thrown.status).toBe(4)
  expect(JSON.parse(thrown.stdout)).toMatchObject({
    kind: 'unavailable', code: 'CTL_WAIT_ANY_FAILED',
    value: { items: [
      { sessionId: 'boom', disposition: 'completed', result: { kind: 'error', code: 'FIXTURE_WAIT_FAILED', message: 'Fixture wait failed' } },
      { sessionId: 'other', disposition: 'completed', result: { kind: 'ok' } },
    ] },
  })
})

test('parent SIGINT/SIGTERM after launch cancels only caller-owned reads and preserves completed items', async () => {
  for (const [signal, exit] of [['SIGINT', 130], ['SIGTERM', 143]]) {
    await withWaitAny(['done', 'wait'], [], plan({
      done: { reason: 'timeout' },
      wait: { gate: 'wait' },
    }), async api => {
      await api.waitGate('wait')
      api.interrupt(signal)
      const result = await api.finish()
      expect(result.code, result.stderr).toBe(exit)
      expect(result.signal).toBeNull()
      expect(result.body).toMatchObject({
        kind: 'unavailable', code: 'CTL_INTERRUPTED',
        value: { items: [
          { sessionId: 'done', disposition: 'completed', result: { kind: 'ok', value: { reason: 'timeout' } } },
          { sessionId: 'wait', disposition: 'cancelled-by-caller', result: { kind: 'unavailable', code: 'NATIVE_READ_CANCELLED' } },
        ] },
      })
      expect(result.body.value.items).toHaveLength(2)
      expect(waitArgs(result.calls).map(args => args[0])).toEqual(['done', 'wait'])
      expectSingleOwnedClose(result.calls)
    })
  }
}, 12_000)

test('wait-any stdout EPIPE is not classified as an OS-signal interruption', async () => {
  await withWaitAny(['one'], [], plan({ one: { gate: 'one', reason: 'idle' } }), async api => {
    await api.waitGate('one')
    api.child.stdout.destroy()
    api.gate('one')
    const result = await api.finish()
    expect(result.signal).toBeNull()
    expect(result.code).toBe(4)
    expect(result.stderr).toContain('EPIPE')
    expect(result.code).not.toBe(130)
    expect(result.code).not.toBe(143)
    expectSingleOwnedClose(result.calls)
  })
}, 8000)

test('a winner locks before abort, keeps post-winner cancellation provenance, and keeps late real results', async () => {
  await withWaitAny(['win', 'lose', 'stale', 'late', 'lateCancel'], [], plan({
    win: { gate: 'win', reason: 'idle' },
    lose: { gate: 'lose' },
    stale: { gate: 'stale', failure: 'stale', abortResult: 'ignore' },
    late: { gate: 'late', reason: 'timeout', abortResult: 'ignore' },
    lateCancel: { gate: 'lateCancel', failure: 'cancelled', abortResult: 'ignore' },
  }), async api => {
    for (const name of ['win', 'lose', 'stale', 'late', 'lateCancel']) await api.waitGate(name)
    await api.waitFor('all waits launched', list => list.filter(row => row.method === 'waitSession').length === 5)
    api.gate('win')
    await api.waitCall(row => row.method === 'waitAny.aborted' && row.args[0] === 'lose')
    api.interrupt('SIGINT')
    await api.waitCall(row => row.method === 'waitAny.signal' && row.args[0] === 'SIGINT')
    api.gate('stale')
    api.gate('late')
    api.gate('lateCancel')
    const result = await api.finish()
    expect(result.code, result.stderr).toBe(130)
    expect(result.signal).toBeNull()
    expect(result.body).toMatchObject({
      kind: 'ok', value: { sessionId: 'win', reason: 'idle' },
    })
    const items = result.body.value.items
    expect(items).toHaveLength(5)
    expect(items.map(item => [item.sessionId, item.disposition])).toEqual([
      ['win', 'completed'],
      ['lose', 'cancelled-after-winner'],
      ['stale', 'completed'],
      ['late', 'completed'],
      ['lateCancel', 'cancelled-after-winner'],
    ])
    expect(items[1].result).toEqual({ kind: 'unavailable', code: 'NATIVE_READ_CANCELLED', message: 'The read was cancelled by the caller.' })
    expect(items[2].result).toMatchObject({ kind: 'stale', code: 'NATIVE_GENERATION_STALE' })
    expect(items[3].result).toMatchObject({ kind: 'ok', value: { reason: 'timeout' } })
    expect(items[4].result).toMatchObject({ kind: 'unavailable', code: 'NATIVE_READ_CANCELLED' })
    expectSingleOwnedClose(result.calls)
  })
}, 10_000)

test('wait-any --compact projects each ok item and --no-output omits every ok output with maxMessages=1', () => {
  const compact = runWaitAny(['one', 'two'], ['--compact', '--timeout-ms', '20'], {
    FIXTURE_COMPACT: 'canonical',
    FIXTURE_WAIT_PLAN: JSON.stringify({ one: { reason: 'idle' }, two: { reason: 'timeout' } }),
  })
  expect(compact.status, compact.stdout + compact.stderr).toBe(0)
  const parsed = JSON.parse(compact.stdout)
  expect(parsed.value.sessionId).toBe('one')
  expect(parsed.value.reason).toBe('idle')
  expect(parsed.value.items).toHaveLength(2)
  expect(parsed.value.items[0]).toMatchObject({
    sessionId: 'one', disposition: 'completed', result: { kind: 'ok', value: { reason: 'idle', compact: true } },
  })
  expect(parsed.value.items[0].result.value.output).toEqual({ records: canonicalCompact, truncated: true })
  expect(parsed.value.items[1]).toMatchObject({
    sessionId: 'two', disposition: 'completed', result: { kind: 'ok', value: { reason: 'timeout', compact: true } },
  })
  expect(waitArgs(scene.calls()).map(args => args[0])).toEqual(['one', 'two'])
  expect(waitArgs(scene.calls())[0][1]).toEqual({ timeoutMs: 20 })
  const start = scene.calls().length
  const omitted = runWaitAny(['one'], ['--no-output', '--after-seq', '7', '--timeout-ms', '20'], {
    FIXTURE_WAIT_PLAN: JSON.stringify({ one: { reason: 'input-required' } }),
  })
  expect(omitted.status, omitted.stdout + omitted.stderr).toBe(6)
  expect(JSON.parse(omitted.stdout)).toEqual({
    kind: 'ok', value: {
      sessionId: 'one', reason: 'input-required',
      items: [{ sessionId: 'one', disposition: 'completed', result: { kind: 'ok', value: {
        reason: 'input-required', state: waitState, outputOmitted: true,
      } } }],
    },
  })
  expect(JSON.parse(omitted.stdout).value.items[0].result.value).not.toHaveProperty('output')
  expect(waitArgs(scene.calls().slice(start))).toEqual([
    ['one', { timeoutMs: 20, afterSeq: 7, maxMessages: 1 }, true],
  ])
})

test('wait-any validates inputs and conflicts before attach, dedupes in input order, and uses dynamic completion', () => {
  const count = scene.calls().length
  for (const args of [
    ['--config', scene.config, '--json', 'session', 'wait-any'],
    waitAnyArgs(['one', ' ']),
    waitAnyArgs(['one'], ['--no-output', '--max-messages', '2']),
    waitAnyArgs(['one'], ['--no-output', '--compact']),
    waitAnyArgs(['one'], ['--compact', '--no-output']),
    waitAnyArgs(['one'], ['--timeout-ms', 'x']),
    waitAnyArgs(['one'], ['--after-seq', '-2']),
    waitAnyArgs(['one'], ['--max-messages', '0']),
  ]) {
    const rejected = scene.run(args)
    expect(rejected.status, args.join(' ')).toBe(2)
  }
  expect(scene.calls()).toHaveLength(count)

  const deduped = runWaitAny(['two', 'one', 'two'], [], plan({
    two: { reason: 'timeout' }, one: { reason: 'timeout' },
  }))
  expect(deduped.status).toBe(5)
  expect(JSON.parse(deduped.stdout).value.items.map(item => item.sessionId)).toEqual(['two', 'one'])
  expect(waitArgs(scene.calls()).map(args => args[0])).toEqual(['two', 'one'])
})
