import { beforeEach, afterEach, expect, test } from 'vitest'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import { consumer } from './support/consumer.mjs'

let scene
beforeEach(() => { scene = consumer() })
afterEach(() => scene.close())
const run = (args, env) => scene.run(['--config', scene.config, '--json', ...args], env)
const body = result => JSON.parse(result.stdout)
const operations = () => scene.calls().filter(row => !['attach', 'close'].includes(row.method))

test('Workspace list retains registry-global facts and create forwards the literal Host path', () => {
  const list = run(['workspace', 'list'])
  expect(list.status, list.stdout + list.stderr).toBe(0)
  expect(body(list)).toEqual({ kind: 'ok', value: { items: [{ workspaceId: 'ws', path: '/host/project', title: 'Project', sessionIds: ['one'] }], archivedSessionIds: ['old'], pinnedSessionIds: ['one'] } })
  const path = '/host/project/../other/'
  const create = run(['workspace', 'create', path])
  expect(create.status, create.stdout + create.stderr).toBe(0)
  expect(body(create)).toMatchObject({ kind: 'committed', value: { workspace: { path }, created: true } })
  expect(operations()).toEqual([{ method: 'listWorkspaces', args: [] }, { method: 'createWorkspace', args: [path] }])
})

test('Session create forwards exactly the selected Host location or the official default', () => {
  for (const [args, input] of [
    [[], {}],
    [['--workspace', 'ws', '--preset', 'standard', '--id', 'requested'], { workspaceId: 'ws', agentPreset: 'standard', sessionId: 'requested' }],
    [['--cwd', '/host/a/../b'], { cwd: '/host/a/../b' }],
  ]) {
    const result = run(['session', 'create', ...args])
    expect(result.status, result.stdout + result.stderr).toBe(0)
    expect(body(result)).toEqual({ kind: 'committed', value: { sessionId: 'created' } })
    expect(operations().at(-1)).toEqual({ method: 'createSession', args: [input] })
  }
  for (const args of [['session', 'create', '--workspace', 'ws', '--cwd', '/host'], ['session', 'create', '--cwd', 'relative'], ['workspace', 'create', 'relative']]) {
    expect(run(args).status).toBe(2)
  }
  expect(operations()).toHaveLength(3)
})

test('partial Session publication and unknown create retain identity and never retry', () => {
  for (const kind of ['partial', 'unknown']) {
    const result = run(['session', 'create', '--id', 'requested'], { FIXTURE_CREATE: kind })
    expect(result.status, result.stdout + result.stderr).toBe(3)
    expect(body(result)).toMatchObject(kind === 'partial'
      ? { kind: 'published-with-error', sessionId: 'published', requestedSessionId: 'requested' }
      : { kind: 'unknown', requestedSessionId: 'requested' })
  }
  expect(operations()).toEqual(Array(2).fill({ method: 'createSession', args: [{ sessionId: 'requested' }] }))
})

test('archive never opens or cancels a Session and preserves official active refusal', () => {
  const active = run(['session', 'archive', 'one'], { FIXTURE_ARCHIVE: 'active' })
  expect(active.status).toBe(1)
  expect(body(active)).toMatchObject({ kind: 'rejected', code: 'workspace/session-active' })
  for (const [verb, archived] of [['archive', true], ['unarchive', false]]) {
    const result = run(['session', verb, 'one'])
    expect(result.status, result.stdout + result.stderr).toBe(0)
    expect(body(result)).toEqual({ kind: 'committed', value: { archivedSessionIds: archived ? ['one'] : [] } })
  }
  expect(operations()).toEqual([true, true, false].map(archived => ({ method: 'setSessionArchived', args: ['one', archived] })))
})

test('rename and cancellation preserve distinct committed and admission receipts and release the owned handle', () => {
  const title = '  exact title  '
  const rename = run(['session', 'rename', 'one', title])
  expect(rename.status, rename.stdout + rename.stderr).toBe(0)
  expect(body(rename)).toEqual({ kind: 'committed', value: { title, seq: 4 } })
  const cancel = run(['session', 'cancel', 'one'])
  expect(cancel.status, cancel.stdout + cancel.stderr).toBe(0)
  expect(body(cancel)).toEqual({ kind: 'accepted' })
  expect(operations()).toEqual([
    { method: 'openSession', args: ['one'] }, { method: 'rename', args: [title] }, { method: 'session.close', args: [] },
    { method: 'openSession', args: ['one'] }, { method: 'cancel', args: [] }, { method: 'session.close', args: [] },
  ])
})

test('stdout failure after a committed mutation retains the exact commit receipt', async () => {
  const child = scene.start(['--config', scene.config, '--json', 'session', 'rename', 'one', 'new title'], { FIXTURE_RENAME: 'wait-input' })
  const exited = once(child, 'close')
  let stderr = ''
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk })
  try {
    const deadline = Date.now() + 3000
    while (!operations().some(row => row.method === 'rename')) {
      if (child.exitCode !== null || child.signalCode !== null || Date.now() >= deadline) throw Error('rename not reached: ' + stderr)
      await delay(10)
    }
    child.stdout.destroy()
    child.stdin.end('release')
    const [code, signal] = await Promise.race([exited, delay(3000, undefined, { ref: false }).then(() => { throw Error('rename not settled') })])
    expect(code, stderr).toBe(0)
    expect(signal).toBeNull()
    expect(stderr).toContain('EPIPE')
    expect(stderr.split('\n').filter(line => line.startsWith('{')).map(JSON.parse)).toContainEqual({ kind: 'committed', value: { title: 'new title', seq: 4 } })
    expect(scene.calls().map(row => row.method)).toEqual(['attach', 'openSession', 'rename', 'session.close', 'close'])
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    await exited
  }
}, 8000)

test('signal during an unsignalled SDK write closes the owned root, preserving unknown settlement', async () => {
  const child = scene.start(['--config', scene.config, '--json', 'session', 'rename', 'one', 'new title'], { FIXTURE_RENAME: 'pending' })
  const exited = once(child, 'close')
  let stdout = '', stderr = ''
  child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk })
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk })
  try {
    const deadline = Date.now() + 3000
    while (!operations().some(row => row.method === 'rename')) {
      if (child.exitCode !== null || child.signalCode !== null || Date.now() >= deadline) throw Error('rename not reached: ' + stderr)
      await delay(10)
    }
    child.kill('SIGINT')
    const [code, signal] = await Promise.race([exited, delay(3000, undefined, { ref: false }).then(() => { throw Error('rename not settled') })])
    expect(code, stdout + stderr).toBe(3)
    expect(signal).toBeNull()
    expect(JSON.parse(stdout)).toMatchObject({ kind: 'unknown' })
    expect(scene.calls().map(row => row.method)).toEqual(['attach', 'openSession', 'rename', 'close', 'rename.settled', 'session.close'])
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    await exited
  }
}, 8000)
