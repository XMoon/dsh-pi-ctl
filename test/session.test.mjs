import { beforeEach, afterEach, expect, test } from 'vitest'
import { once } from 'node:events'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { consumer } from './support/consumer.mjs'

let scene
beforeEach(() => { scene = consumer() })
afterEach(() => scene.close())
const run = (args, env, input) => scene.run(['--config', scene.config, '--json', 'session', ...args], env, input)
const body = result => JSON.parse(result.stdout)
const methods = () => scene.calls().map(row => row.method)

// Synchronize with the actual SDK call boundary in the child, not elapsed time.
async function interruptSend(env, ready, interrupt, args = ['send', 'one', 'message']) {
  const start = methods().length
  const child = scene.start(['--config', scene.config, '--json', 'session', ...args], env)
  const exited = once(child, 'close')
  let stdout = '', stderr = ''
  child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk })
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk })
  try {
    const deadline = Date.now() + 3000
    while (!methods().slice(start).includes(ready)) {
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

test('one-shot snapshot preserves the actual DTO and releases only its retained Session and root', () => {
  const result = run(['snapshot', 'one'])
  expect(result.status, result.stdout + result.stderr).toBe(0)
  expect(body(result)).toEqual({ kind: 'ok', value: {
    sessionId: 'one', pendingSubmissions: [{ requestId: 'queued', placement: 'queued', time: 1, text: 'queued text', attachments: [] }],
    running: true, subagent: null, removed: false, openState: 'open', openError: null,
    historyWasPartial: true, blank: false, lastAgentError: null, awaitingFirstTurn: false,
    projections: {
      state: 'current', tokenUsage: { uncachedInputTokens: 10, outputTokens: 2, cacheReadTokens: 0, cacheWriteTokens: 0 },
      contextPressure: { pressureTokens: 12, contextWindow: 1000 },
      userQuestions: { active: [{ callId: 'question-call', questions: [{ id: 'q', question: 'Proceed?' }], state: 'continued' }], settled: [] },
      inbox: { 'next-turn': [], 'next-step': [] },
    },
  } })
  const loading = run(['snapshot', 'one'], { FIXTURE_SNAPSHOT: 'loading' })
  expect(loading.status).toBe(0)
  expect(body(loading).value.projections).toEqual({ state: 'unavailable', reason: 'loading' })
  const stale = run(['snapshot', 'one'], { FIXTURE_SNAPSHOT: 'stale' })
  expect(stale.status).toBe(4)
  expect(body(stale)).toMatchObject({ kind: 'stale', code: 'NATIVE_GENERATION_STALE' })
  const absent = run(['snapshot', 'missing'], { FIXTURE_OPEN: 'rejected' })
  expect(absent.status).toBe(1)
  expect(body(absent)).toMatchObject({ kind: 'rejected', code: 'session/not-found' })
  expect(methods()).toEqual([...Array(3).fill(['attach', 'openSession', 'snapshot', 'session.close', 'close']).flat(), 'attach', 'openSession', 'close'])
})

test('list filters intersect official roster, Workspace membership and global archive set without per-Session reads', () => {
  const env = { FIXTURE_OBSERVATION: 'ready' }
  for (const [flags, ids, registry] of [
    [['--running'], ['one'], false],
    [['--idle'], ['two', 'three', 'old'], false],
    [['--workspace', 'ws', '--unarchived'], ['one', 'two'], true],
    [['--workspace', 'ws', '--idle', '--archived'], ['old'], true],
    [['--archived'], ['old'], true],
  ]) {
    const result = run(['list', ...flags], env)
    expect(result.status, result.stdout + result.stderr).toBe(0)
    expect(body(result).value.map(row => row.sessionId)).toEqual(ids)
    expect(methods().slice(-(registry ? 4 : 3))).toEqual(['attach', 'listSessions', ...(registry ? ['listWorkspaces'] : []), 'close'])
  }
  const missing = run(['list', '--workspace', 'missing'], env)
  expect(missing.status).toBe(1)
  expect(body(missing)).toMatchObject({ kind: 'rejected', code: 'CTL_WORKSPACE_NOT_IN_ROSTER' })
  const failed = run(['list', '--archived'], { ...env, FIXTURE_WORKSPACES: 'unavailable' })
  expect(failed.status).toBe(4)
  expect(body(failed)).toMatchObject({ kind: 'unavailable', code: 'NATIVE_WORKSPACE_UNAVAILABLE' })
  expect(body(failed)).not.toHaveProperty('value')
  const count = methods().length
  for (const args of [['--idle', '--running'], ['--archived', '--unarchived'], ['--workspace', ' ']]) expect(run(['list', ...args], env).status).toBe(2)
  expect(methods()).toHaveLength(count)
  expect(methods()).not.toContain('openSession')
  expect(methods()).not.toContain('readSessionState')
})

test('attention samples exact scoped targets including non-running questions, and distinguishes no input from failed reads', () => {
  const env = { FIXTURE_OBSERVATION: 'partial' }
  const result = run(['attention', 'two', 'three', 'two', 'old', 'missing'], env)
  expect(result.status, result.stdout + result.stderr).toBe(4)
  expect(body(result)).toEqual({ kind: 'unavailable', code: 'CTL_ATTENTION_INCOMPLETE', message: 'Some Session states could not be sampled.', value: { items: [
    { sessionId: 'two', result: { kind: 'ok', value: { pendingInput: ['question'], running: false, active: true, cursor: 12 } } },
    { sessionId: 'three', result: { kind: 'ok', value: { pendingInput: [], running: false, active: false, cursor: 12 } } },
    { sessionId: 'old', result: { kind: 'stale', code: 'NATIVE_GENERATION_STALE', message: 'Lost sample' } },
    { sessionId: 'missing', result: { kind: 'rejected', code: 'CTL_SESSION_NOT_IN_ROSTER', message: 'Session is not in the sampled roster.' } },
  ] } })
  expect(methods()).toEqual(['attach', 'listSessions', 'readSessionState', 'readSessionState', 'readSessionState', 'close'])
  expect(scene.calls().filter(row => row.method === 'readSessionState').map(row => row.args)).toEqual([['two', true], ['three', true], ['old', true]])
  for (const [scope, ids] of [[['--workspace', 'ws'], ['one', 'two', 'old']], [['--all'], ['one', 'two', 'three', 'old']]]) {
    const r = run(['attention', ...scope], { FIXTURE_OBSERVATION: 'ready' })
    expect(r.status, r.stdout + r.stderr).toBe(0)
    expect(body(r).value.items.map(row => row.sessionId)).toEqual(ids)
    expect(body(r).value.items[0].result.value.pendingInput).toEqual(['approval', 'other'])
    expect(methods().slice(-(ids.length + (scope[0] === '--workspace' ? 4 : 3)))).toEqual(['attach', 'listSessions', ...(scope[0] === '--workspace' ? ['listWorkspaces'] : []), ...ids.map(() => 'readSessionState'), 'close'])
  }
  for (const e of [{ FIXTURE_SEARCH_ROSTER: 'unavailable' }, { FIXTURE_WORKSPACES: 'unavailable' }]) {
    const failed = run(['attention', '--workspace', 'ws'], { ...env, ...e })
    expect(failed.status).toBe(4)
    expect(body(failed)).not.toHaveProperty('value')
  }
  const empty = run(['attention', '--all'], { FIXTURE_OBSERVATION: 'empty' })
  expect(empty.status, empty.stdout + empty.stderr).toBe(0)
  expect(body(empty)).toEqual({ kind: 'ok', value: { items: [] } })
  expect(methods().slice(-3)).toEqual(['attach', 'listSessions', 'close'])
  const thrown = run(['attention', 'one', 'old', 'two'], { FIXTURE_OBSERVATION: 'throw' })
  expect(thrown.status, thrown.stdout + thrown.stderr).toBe(4)
  expect(body(thrown)).toMatchObject({ kind: 'unavailable', value: { items: [
    { sessionId: 'one', result: { kind: 'ok' } },
    { sessionId: 'old', result: { code: 'FIXTURE_READ_FAILED', message: 'Read failed' } },
    { sessionId: 'two', result: { kind: 'ok' } },
  ] } })
  const count = methods().length
  for (const args of [[], ['one', '--all'], ['--workspace', 'ws', '--all'], [' ']]) expect(run(['attention', ...args], env).status).toBe(2)
  expect(methods()).toHaveLength(count)
  expect(methods()).not.toContain('openSession')
})

test('interrupted attention keeps completed samples and does not dispatch later reads', async () => {
  const child = scene.start(['--config', scene.config, '--json', 'session', 'attention', 'one', 'two', 'three'], { FIXTURE_OBSERVATION: 'abort' })
  const exited = once(child, 'close')
  let stdout = '', stderr = ''
  child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk })
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk })
  try {
    const deadline = Date.now() + 3000
    while (!methods().includes('attention.waiting')) {
      if (child.exitCode !== null || child.signalCode !== null || Date.now() >= deadline) throw Error('Attention read not reached: ' + stdout + stderr)
      await delay(10)
    }
    scene.interrupt(child)
    const [code, signal] = await Promise.race([exited, delay(3000, undefined, { ref: false }).then(() => { throw Error('Attention did not settle: ' + stderr) })])
    expect(code, stdout + stderr).toBe(130)
    expect(signal).toBeNull()
    expect(JSON.parse(stdout)).toMatchObject({ kind: 'unavailable', value: { items: [
      { sessionId: 'one', result: { kind: 'ok', value: { pendingInput: ['approval', 'other'] } } },
      { sessionId: 'two', result: { kind: 'unavailable', code: 'NATIVE_READ_CANCELLED' } },
      { sessionId: 'three', result: { kind: 'not-dispatched' } },
    ] } })
    expect(methods()).toEqual(['attach', 'listSessions', 'readSessionState', 'readSessionState', 'attention.waiting', 'close'])
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    await exited
  }
}, 8000)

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
  const result = await interruptSend({ FIXTURE_OPEN: 'pending' }, 'openSession', child => scene.interrupt(child))
  expect(result.code, result.stdout + result.stderr).toBe(130)
  expect(result.signal).toBeNull()
  expect(body(result)).toMatchObject({ kind: 'closed' })
  expect(methods()).toEqual(['attach', 'listWorkspaces', 'openSession', 'close', 'open.settled'])
}, 8000)

test('SIGINT after mint preserves the SDK unknown receipt and takes precedence over signal exit', async () => {
  const result = await interruptSend({ FIXTURE_PROMPT: 'wait-abort' }, 'prompt', child => scene.interrupt(child))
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

test('a missing content search method leaves metadata search available and preserves the partial result', () => {
  const env = { FIXTURE_SEARCH_ROSTER: 'metadata', FIXTURE_SEARCH: 'missing' }
  const content = run(['search', 'BUILD', '--content'], env)
  expect(content.status).toBe(4)
  expect(body(content)).toMatchObject({ kind: 'unsupported', code: 'CTL_SDK_CAPABILITY' })
  const metadata = run(['search', 'BUILD'], env)
  expect(metadata.status).toBe(0)
  expect(body(metadata)).toMatchObject({ kind: 'ok', value: { items: [{ sessionId: 'one' }] } })
  const all = run(['search', 'BUILD', '--all'], env)
  expect(all.status).toBe(4)
  expect(body(all)).toMatchObject({ kind: 'unsupported', code: 'CTL_SDK_CAPABILITY', value: {
    metadata: { kind: 'ok', value: { items: [{ sessionId: 'one' }] } },
    content: { kind: 'unsupported', code: 'CTL_SDK_CAPABILITY' },
  } })
  expect(methods()).toEqual(['attach', 'close', 'attach', 'listSessions', 'listWorkspaces', 'close', 'attach', 'listSessions', 'listWorkspaces', 'close'])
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

test('read delegates message-window bounds beyond the SDK default to the SDK while rejecting an explicit contradiction', () => {
  const large = run(['read', 'one', '--min-messages', '51', '--min-turns', '1'])
  expect(large.status, large.stdout + large.stderr).toBe(0)
  expect(scene.calls().find(row => row.method === 'readSession').args[1]).toMatchObject({ turnWindow: { minMessages: 51, minTurns: 1 } })
  const count = scene.calls().length
  const contradiction = run(['read', 'one', '--max-messages', '5', '--min-messages', '6', '--min-turns', '1'])
  expect(contradiction.status).toBe(2)
  expect(scene.calls()).toHaveLength(count)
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


test('explicit parent discovers the exact continuable child before each read, preserving root arguments and release order', () => {
  for (const [args, expected] of [
    [['info', 'child', '--parent', 'one'], { method: 'readSessionInfo', args: ['child', true] }],
    [['status', 'child', '--parent', 'one'], { method: 'readSessionState', args: ['child', true] }],
    [['read', 'child', '--parent', 'one', '--before-seq', '12', '--max-messages', '5', '--min-messages', '2', '--min-turns', '1'], { method: 'readSession', args: ['child', { beforeSeq: 12, maxMessages: 5, turnWindow: { minMessages: 2, minTurns: 1 } }, true] }],
  ]) {
    const start = scene.calls().length
    const result = run(args, { FIXTURE_CHILD: 'ready' })
    expect(result.status, result.stdout + result.stderr).toBe(0)
    expect(body(result).kind).toBe('ok')
    expect(scene.calls().slice(start + 1)).toEqual([
      { method: 'openSession', args: ['one'] },
      { method: 'observeSubagents', args: ['one'] },
      { method: 'subagents.unsubscribe', args: ['one'] },
      { method: 'snapshot', args: ['one'] },
      expected,
      { method: 'snapshot', args: ['one'] },
      { method: 'session.close', args: ['one'] },
      { method: 'close', args: [] },
    ])
  }
})

test('child discovery refuses missing, diagnostic, non-direct or unsupported addresses without falling back', () => {
  for (const [mode, code, exit] of [
    ['missing', 'CTL_CHILD_ADDRESS_UNAVAILABLE', 4],
    ['diagnostic', 'CTL_CHILD_ADDRESS_UNAVAILABLE', 4],
    ['parent-unavailable', 'CTL_CHILD_ADDRESS_UNAVAILABLE', 4],
    ['wrong-root', 'CTL_CHILD_PARENT_MISMATCH', 1],
    ['wrong-parent', 'CTL_CHILD_PARENT_MISMATCH', 1],
    ['nested', 'CTL_CHILD_PARENT_MISMATCH', 1],
    ['external', 'CTL_CHILD_MODE_UNSUPPORTED', 4],
    ['one-shot', 'CTL_CHILD_MODE_UNSUPPORTED', 4],
    ['stale', 'NATIVE_GENERATION_STALE', 4],
    ['unavailable', 'CTL_CHILD_ADDRESS_UNAVAILABLE', 4],
  ]) {
    const start = methods().length
    const result = run(['send', 'child', 'text', '--parent', 'one'], { FIXTURE_CHILD: mode })
    expect(result.status, result.stdout + result.stderr).toBe(exit)
    expect(body(result).code).toBe(code)
    expect(methods().slice(start)).toEqual(['attach', 'openSession', 'observeSubagents', 'subagents.unsubscribe', 'session.close', 'close'])
  }
  const start = methods().length
  expect(run(['info', 'other-child', '--parent', 'one'], { FIXTURE_CHILD: 'ready' }).status).toBe(4)
  expect(methods().slice(start)).not.toContain('readSessionInfo')
  for (const args of [
    ['info', 'one', '--parent', 'one'], ['status', 'child', '--parent', ' '],
    ['snapshot', 'child', '--parent', 'one'], ['resolve', 'child', 'request', '--parent', 'one'],
  ]) {
    const count = methods().length
    expect(run(args).status).toBe(2)
    expect(methods().length).toBe(count)
  }
})

test('child send checks the child archive set, preserves ordered image input and closes child before parent; cancel bypasses archive admission', () => {
  const image = join(scene.root, 'image.png')
  writeFileSync(image, Buffer.from([1, 2, 3]))
  const descriptor = JSON.stringify({ type: 'image', path: image, mediaType: 'image/png' })
  const env = { FIXTURE_CHILD: 'ready' }
  const result = run(['send', 'child', 'text', '--parent', 'old', '--steer', '--attachment', descriptor], env)
  expect(result.status, result.stdout + result.stderr).toBe(0)
  expect(body(result)).toMatchObject({ kind: 'accepted', requestId: 'official-request' })
  expect(scene.calls().slice(1)).toEqual([
    { method: 'openSession', args: ['old'] },
    { method: 'observeSubagents', args: ['old'] },
    { method: 'subagents.unsubscribe', args: ['old'] },
    { method: 'snapshot', args: ['old'] },
    { method: 'listWorkspaces', args: [] },
    { method: 'snapshot', args: ['old'] },
    { method: 'openSession', args: ['child'] },
    { method: 'snapshot', args: ['old'] },
    { method: 'snapshot', args: ['child'] },
    { method: 'prompt', args: ['child', [{ type: 'text', text: 'text' }, { type: 'image', mediaType: 'image/png', bytes: [1, 2, 3] }], 'steer', true] },
    { method: 'session.close', args: ['child'] },
    { method: 'session.close', args: ['old'] },
    { method: 'close', args: [] },
  ])
  const archived = run(['send', 'old', 'text', '--parent', 'one'], { FIXTURE_CHILD: 'archived' })
  expect(body(archived).code).toBe('CTL_SESSION_ARCHIVED')
  expect(archived.status).toBe(1)
  const start = methods().length
  const cancel = run(['cancel', 'old', '--parent', 'one'], { FIXTURE_CHILD: 'archived' })
  expect(cancel.status).toBe(0)
  expect(body(cancel).kind).toBe('accepted')
  expect(methods().slice(start)).not.toContain('listWorkspaces')
  expect(scene.calls().slice(-4)).toEqual([
    { method: 'cancel', args: ['old'] }, { method: 'session.close', args: ['old'] },
    { method: 'session.close', args: ['one'] }, { method: 'close', args: [] },
  ])
  const count = methods().length
  const file = run(['send', 'child', '--parent', 'one', '--attachment', JSON.stringify({ type: 'file', path: image })], env)
  expect(file.status).toBe(2)
  expect(methods().length).toBe(count)
})

test('child admission refuses changed parent or generation before dispatch, and a replacement cannot publish a successful read', () => {
  for (const [mode, loss, code] of [
    ['ready', 'discovery', 'NATIVE_GENERATION_STALE'],
    ['ready', 'archive', 'NATIVE_GENERATION_STALE'],
    ['ready', 'child-open', 'NATIVE_GENERATION_STALE'],
    ['wrong-binding', '', 'CTL_CHILD_PARENT_MISMATCH'],
    ['cold-refusal', '', 'NATIVE_SESSION_OPEN_FAILED'],
  ]) {
    const start = methods().length
    const result = run(['send', 'child', 'text', '--parent', 'one'], { FIXTURE_CHILD: mode, FIXTURE_CHILD_LOSS: loss })
    expect(body(result).code).toBe(code)
    expect(result.status).toBe(mode === 'wrong-binding' ? 1 : 4)
    expect(methods().slice(start)).not.toContain('prompt')
    expect(scene.calls().slice(-2)).toEqual([{ method: 'session.close', args: ['one'] }, { method: 'close', args: [] }])
  }
  const removed = run(['send', 'child', 'text', '--parent', 'one'], { FIXTURE_CHILD: 'ready', FIXTURE_CHILD_REMOVED: 'archive' })
  expect(body(removed).code).toBe('CTL_CHILD_ADDRESS_UNAVAILABLE')
  for (const verb of ['info', 'status', 'read']) {
    const result = run([verb, 'child', '--parent', 'one'], { FIXTURE_CHILD: 'ready', FIXTURE_CHILD_LOSS: 'read' })
    expect(result.status).toBe(4)
    expect(body(result)).toMatchObject({ kind: 'stale', code: 'NATIVE_GENERATION_STALE' })
    expect(body(result).value).toBeUndefined()
  }
})

test('child mutation receipts survive generation loss without replay, and interruption releases pending discovery', async () => {
  for (const [verb, mode, expected, exit] of [
    ['send', 'ready', 'accepted', 0], ['send', 'ready', 'unknown', 3],
    ['cancel', 'ready', 'accepted', 0], ['cancel', 'cancel-unknown', 'unknown', 3],
  ]) {
    const start = methods().length
    const method = verb === 'send' ? 'prompt' : 'cancel'
    const result = run([verb, 'child', '--parent', 'one', ...(verb === 'send' ? ['text'] : [])], {
      FIXTURE_CHILD: mode, FIXTURE_CHILD_LOSS: method, FIXTURE_PROMPT: expected === 'unknown' ? 'unknown' : '',
    })
    expect(result.status, result.stdout + result.stderr).toBe(exit)
    expect(body(result).kind).toBe(expected)
    if (verb === 'send') expect(body(result).requestId).toBe('official-request')
    expect(methods().slice(start).filter(x => x === method)).toHaveLength(1)
  }
  const start = methods().length
  const interrupted = await interruptSend({ FIXTURE_CHILD: 'pending' }, 'observeSubagents', child => scene.interrupt(child), ['send', 'child', 'text', '--parent', 'one'])
  expect(interrupted.code).toBe(130)
  expect(methods().slice(start)).toEqual(['attach', 'openSession', 'observeSubagents', 'subagents.unsubscribe', 'session.close', 'close'])
})
