import { beforeEach, afterEach, expect, test } from 'vitest'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import { consumer } from './support/consumer.mjs'

let scene
beforeEach(() => { scene = consumer() })
afterEach(() => scene.close())
const run = (args, env, input) => scene.run(['--config', scene.config, '--json', 'session', ...args], env, input)
const body = result => JSON.parse(result.stdout)
const methods = () => scene.calls().map(row => row.method)

// Synchronize with the actual SDK call boundary in the child, not elapsed time.
async function interruptSend(env, ready, interrupt) {
  const child = scene.start(['--config', scene.config, '--json', 'session', 'send', 'one', 'message'], env)
  const exited = once(child, 'close')
  let stdout = '', stderr = ''
  child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk })
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk })
  try {
    const deadline = Date.now() + 3000
    while (!methods().includes(ready)) {
      if (child.exitCode !== null || child.signalCode !== null || Date.now() >= deadline) {
        throw new Error('Child did not reach ' + ready + ': ' + stdout + stderr)
      }
      await delay(10)
    }
    interrupt(child)
    const [code, signal] = await Promise.race([
      exited,
      delay(3000, undefined, { ref: false }).then(() => { throw new Error('Child did not settle: ' + stderr) }),
    ])
    return { code, signal, stdout, stderr }
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    await exited
  }
}

test('passive reads route to the exact root methods without opening a Session', () => {
  for (const [args, value] of [
    [['list'], [{ sessionId: 'one', running: false }]],
    [['search', 'exact query', '--content'], { items: [{ sessionId: 'one', snippet: 'exact query' }] }],
    [['info', 'one'], { sessionId: 'one' }],
    [['status', 'one'], { active: false, queue: null }],
    [['read', 'one', '--before-seq', '12', '--through-seq', '-1', '--max-messages', '5', '--min-messages', '2', '--min-turns', '1'], { cursor: 12, hasMore: true }],
  ]) {
    const result = run(args)
    expect(result.status, result.stdout + result.stderr).toBe(0)
    expect(body(result)).toMatchObject({ kind: 'ok', value })
  }
  expect(methods()).toEqual(['attach', 'listSessions', 'close', 'attach', 'searchSessions', 'close', 'attach', 'readSessionInfo', 'close', 'attach', 'readSessionState', 'close', 'attach', 'readSession', 'close'])
  expect(scene.calls().find(row => row.method === 'readSession').args).toEqual(['one', { beforeSeq: 12, throughSeq: -1, maxMessages: 5, turnWindow: { minMessages: 2, minTurns: 1 } }, true])
})

test('a closed stdout pipe preserves the accepted receipt and never repeats the submission', async () => {
  const result = await interruptSend({ FIXTURE_PROMPT: 'wait-input' }, 'prompt', child => {
    child.stdout.destroy()
    child.stdin.end('release')
  })
  expect(result.code, result.stderr).toBe(0)
  expect(result.signal).toBeNull()
  expect(result.stderr).toContain('EPIPE')
  expect(result.stderr.split('\n').filter(line => line.startsWith('{')).map(JSON.parse))
    .toContainEqual({ kind: 'accepted', requestId: 'official-request' })
  expect(methods()).toEqual(['attach', 'listWorkspaces', 'openSession', 'prompt', 'session.close', 'close'])
}, 8000)

test('SIGINT during a pending open closes the Client and settles without submitting a prompt', async () => {
  const result = await interruptSend({ FIXTURE_OPEN: 'pending' }, 'openSession', child => child.kill('SIGINT'))
  expect(result.code, result.stdout + result.stderr).toBe(130)
  expect(result.signal).toBeNull()
  expect(body(result)).toMatchObject({ kind: 'closed' })
  expect(methods()).toEqual(['attach', 'listWorkspaces', 'openSession', 'close', 'open.settled'])
}, 8000)

test('SIGINT after mint preserves the SDK unknown receipt and takes precedence over signal exit', async () => {
  const result = await interruptSend({ FIXTURE_PROMPT: 'wait-abort' }, 'prompt', child => child.kill('SIGINT'))
  expect(result.code, result.stdout + result.stderr).toBe(3)
  expect(result.signal).toBeNull()
  expect(body(result)).toMatchObject({ kind: 'unknown', requestId: 'official-request' })
  expect(result.stderr).toContain('official-request')
  expect(methods()).toEqual(['attach', 'listWorkspaces', 'openSession', 'prompt', 'prompt.aborted', 'session.close', 'close'])
}, 8000)

test('disabled search is not a successful empty roster', () => {
  const result = run(['search', 'marker', '--content'], { FIXTURE_SEARCH: 'disabled' })
  expect(result.status).toBe(4)
  expect(body(result)).toMatchObject({ kind: 'unavailable', code: 'gateway/internal' })
})

test('default search uses only official roster metadata and Workspace membership even with a disabled content index', () => {
  const env = { FIXTURE_SEARCH_ROSTER: 'metadata', FIXTURE_SEARCH: 'disabled' }
  for (const [query, ids] of [
    [' TWO ', ['two']],
    ['BUILD', ['one']],
    ['/host/other', ['two']],
    ['Project', ['one', 'three']],
    ['Cabinet', ['one']],
    ['/host/project', ['one', 'three']],
    ['not found', []],
  ]) {
    const result = run(['search', query], env)
    expect(result.status, result.stdout + result.stderr).toBe(0)
    expect(body(result).kind).toBe('ok')
    expect(body(result).value.items.map(row => row.sessionId)).toEqual(ids)
  }
  expect(methods()).toEqual(Array(7).fill(['attach', 'listSessions', 'listWorkspaces', 'close']).flat())
})

test('metadata search preserves roster failures rather than reporting no matches', () => {
  for (const env of [{ FIXTURE_SEARCH_ROSTER: 'unavailable' }, { FIXTURE_WORKSPACES: 'unavailable' }]) {
    const result = run(['search', 'one'], env)
    expect(result.status).toBe(4)
    expect(body(result).kind).toBe('unavailable')
    expect(body(result)).not.toHaveProperty('value')
  }
  expect(methods()).toEqual(['attach', 'listSessions', 'close', 'attach', 'listSessions', 'listWorkspaces', 'close'])
})

test('all search keeps independent metadata and content results and reports incomplete search as nonzero', () => {
  for (const mode of ['enabled', 'disabled']) {
    const result = run(['search', ' BUILD ', '--all'], { FIXTURE_SEARCH_ROSTER: 'metadata', FIXTURE_SEARCH: mode })
    expect(result.status).toBe(mode === 'disabled' ? 4 : 0)
    expect(body(result)).toMatchObject({
      kind: mode === 'disabled' ? 'unavailable' : 'ok',
      value: {
        metadata: { kind: 'ok', value: { items: [{ sessionId: 'one', title: 'Build Release' }] } },
        content: mode === 'disabled' ? { kind: 'unavailable', code: 'gateway/internal' } : {
          kind: 'ok', value: { items: [{ sessionId: 'one', snippet: ' BUILD ' }], hasMore: false },
        },
      },
    })
  }
  const unavailable = run(['search', 'BUILD', '--all'], { FIXTURE_WORKSPACES: 'unavailable' })
  expect(unavailable.status).toBe(4)
  expect(body(unavailable)).toMatchObject({ kind: 'unavailable', value: { metadata: { kind: 'unavailable' }, content: { kind: 'ok' } } })
  expect(methods()).toEqual(Array(3).fill(['attach', 'listSessions', 'listWorkspaces', 'searchSessions', 'close']).flat())
  expect(run(['search', 'BUILD', '--all', '--content']).status).toBe(2)
  expect(methods()).toHaveLength(15)
})

test('wait keeps the official stopping reason and output and maps distinct exits', () => {
  for (const [reason, code] of [['idle', 0], ['timeout', 5], ['input-required', 6]]) {
    const result = run(['wait', 'one', '--timeout-ms', '20', '--after-seq', '-1', '--max-messages', '1'], { FIXTURE_WAIT: reason })
    expect(result.status, result.stdout + result.stderr).toBe(code)
    expect(body(result)).toMatchObject({ kind: 'ok', value: { reason, output: { truncated: true } } })
  }
  expect(scene.calls().filter(row => row.method === 'waitSession').map(row => row.args)).toEqual(Array(3).fill(['one', { timeoutMs: 20, afterSeq: -1, maxMessages: 1 }, true]))
  expect(methods()).not.toContain('openSession')
})

test('resolve returns only the original acceptance evidence or unknown', () => {
  const accepted = run(['resolve', 'one', 'original', '--max-messages', '2', '--page-limit', '3'])
  expect(accepted.status).toBe(0)
  expect(body(accepted)).toMatchObject({ kind: 'accepted', requestId: 'original', value: { source: 'inbox-insertion' } })
  const unknown = run(['resolve', 'one', 'original'], { FIXTURE_RESOLVE: 'unknown' })
  expect(unknown.status).toBe(3)
  expect(body(unknown)).toMatchObject({ kind: 'unknown', requestId: 'original' })
  expect(methods()).toEqual(['attach', 'resolvePrompt', 'close', 'attach', 'resolvePrompt', 'close'])
})

test('send uses exact UTF-8 input, default queue and explicit steer, then releases only its handle', () => {
  const first = run(['send', 'one', '  hello 世界  '])
  expect(first.status, first.stdout + first.stderr).toBe(0)
  expect(body(first)).toEqual({ kind: 'accepted', requestId: 'official-request' })
  const second = run(['send', 'one', '--steer', '--stdin'], {}, '第一行\nsecond\n')
  expect(second.status, second.stdout + second.stderr).toBe(0)
  expect(body(second)).toEqual({ kind: 'accepted', requestId: 'official-request' })
  expect(methods()).toEqual(['attach', 'listWorkspaces', 'openSession', 'prompt', 'session.close', 'close', 'attach', 'listWorkspaces', 'openSession', 'prompt', 'session.close', 'close'])
  expect(scene.calls().filter(row => row.method === 'prompt').map(row => row.args)).toEqual([
    [[{ type: 'text', text: '  hello 世界  ' }], 'queue', true],
    [[{ type: 'text', text: '第一行\nsecond\n' }], 'steer', true],
  ])
  expect(second.stderr).toContain('official-request')
})

test('uncertain send outcomes preserve the minted id and never retry', () => {
  for (const mode of ['unknown', 'throw']) {
    const result = run(['send', 'one', 'message'], { FIXTURE_PROMPT: mode })
    expect(result.status).toBe(3)
    expect(body(result)).toMatchObject({ kind: 'unknown', requestId: 'official-request' })
  }
  expect(methods()).toEqual(['attach', 'listWorkspaces', 'openSession', 'prompt', 'session.close', 'close', 'attach', 'listWorkspaces', 'openSession', 'prompt', 'session.close', 'close'])
})

test('invalid command inputs never attach; a rejected open never dispatches a prompt', () => {
  for (const args of [
    ['send', 'one'],
    ['send', 'one', '--stdin', 'extra'],
    ['send', 'one', '--queue', '--steer', 'extra'],
    ['send', 'one', '   '],
    ['read', 'one', '--max-messages', '0'],
    ['read', 'one', '--min-turns', '1'],
    ['wait', 'one', '--timeout-ms', 'x'],
  ]) expect(run(args).status, args.join(' ')).toBe(2)
  expect(methods()).toEqual([])
  const result = run(['send', 'missing', 'message'], { FIXTURE_OPEN: 'rejected' })
  expect(result.status).toBe(1)
  expect(body(result)).toMatchObject({ kind: 'rejected', code: 'session/not-found' })
  expect(methods()).toEqual(['attach', 'listWorkspaces', 'openSession', 'close'])
})

test('follow preserves baseline, same-revision state, append and settle; terminal failure releases the subscription', () => {
  const result = run(['follow', 'one'])
  expect(result.status, result.stdout + result.stderr).toBe(4)
  const frames = result.stdout.trim().split('\n').map(JSON.parse)
  expect(frames.map(frame => frame.type)).toEqual(['baseline', 'state', 'append', 'settle-assistant', 'error'])
  expect(frames[0]).toMatchObject({ sessionId: 'one', revision: 1, entries: [] })
  expect(frames[1]).toMatchObject({ revision: 1 })
  expect(frames[1]).not.toHaveProperty('entries')
  expect(frames[2]).toMatchObject({ revision: 2, entries: [{ event: { seq: 3 } }] })
  expect(frames[3]).toMatchObject({ revision: 3, attemptId: 'attempt', entry: { event: { seq: 3 } } })
  expect(frames[4]).toMatchObject({ result: { kind: 'stale', code: 'NATIVE_GENERATION_STALE' } })
  expect(methods()).toEqual(['attach', 'openSession', 'subscribe', 'unsubscribe', 'session.close', 'close'])
})

test('follow handles a synchronous terminal notification before subscribe returns', () => {
  const result = run(['follow', 'one'], { FIXTURE_FOLLOW: 'early-failure' })
  expect(result.status).toBe(4)
  expect(body(result)).toMatchObject({ type: 'error', result: { kind: 'stale' } })
  expect(methods()).toEqual(['attach', 'openSession', 'subscribe', 'unsubscribe', 'session.close', 'close'])
})
