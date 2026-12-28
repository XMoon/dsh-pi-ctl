import { beforeEach, afterEach, expect, test } from 'vitest'
import { spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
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
  const path = process.platform === 'win32' ? 'C:\\host\\项目 space\\..\\other\\' : '/host/project/../other/'
  const create = run(['workspace', 'create', path])
  expect(create.status, create.stdout + create.stderr).toBe(0)
  expect(body(create)).toMatchObject({ kind: 'committed', value: { workspace: { path }, created: true } })
  expect(operations()).toEqual([{ method: 'listWorkspaces', args: [] }, { method: 'createWorkspace', args: [path] }])
})

test('Session create forwards exactly the selected Host location or the official default', () => {
  for (const [args, input] of [
    [[], {}],
    [['--workspace', 'ws', '--preset', 'standard', '--id', 'requested'], { workspaceId: 'ws', agentPreset: 'standard', sessionId: 'requested' }],
  ]) {
    const result = run(['session', 'create', ...args])
    expect(result.status, result.stdout + result.stderr).toBe(0)
    expect(body(result)).toEqual({ kind: 'committed', value: { sessionId: 'created' } })
    expect(operations().at(-1)).toEqual({ method: 'createSession', args: [input] })
  }
  for (const args of [['session', 'create', '--workspace', 'ws', '--cwd', '/host'], ['session', 'create', '--cwd', 'relative'], ['workspace', 'create', 'relative']]) {
    expect(run(args).status).toBe(2)
  }
  if (process.platform === 'win32') {
    expect(run(['session', 'create', '--cwd', 'C:relative']).status).toBe(2)
    expect(run(['workspace', 'create', 'C:relative']).status).toBe(2)
  }
  expect(operations()).toHaveLength(2)
})

test('cwd creates or reuses the official Workspace before creating a member Session', () => {
  const path = process.platform === 'win32' ? 'C:\\host\\a\\..\\b' : '/host/a/../b'
  for (const mode of ['new', 'existing']) {
    const result = run(['session', 'create', '--cwd', path, '--preset', 'standard', '--id', 'requested'], { FIXTURE_WORKSPACE: mode })
    expect(result.status, result.stdout + result.stderr).toBe(0)
    expect(body(result)).toEqual({ kind: 'committed', value: { sessionId: 'created' }, workspace: { workspace: { workspaceId: 'ws', path, title: 'Project' }, created: mode === 'new' } })
    expect(operations().slice(-2)).toEqual([{ method: 'createWorkspace', args: [path] }, { method: 'createSession', args: [{ workspaceId: 'ws', agentPreset: 'standard', sessionId: 'requested' }] }])
  }
  expect(operations()).toHaveLength(4)
})

test('cwd does not create a Session after an unresolved Workspace and retains a committed Workspace on partial or unknown Session creation', () => {
  for (const [mode, exit] of [['unknown', 3], ['rejected', 1]]) {
    const result = run(['session', 'create', '--cwd', '/host/project'], { FIXTURE_WORKSPACE: mode })
    expect(result.status).toBe(exit)
    expect(body(result)).toMatchObject({ kind: mode, phase: 'workspace' })
  }
  expect(operations()).toEqual(Array(2).fill({ method: 'createWorkspace', args: ['/host/project'] }))
  for (const mode of ['partial', 'unknown']) {
    const result = run(['session', 'create', '--cwd', '/host/project', '--id', 'requested'], { FIXTURE_CREATE: mode })
    expect(result.status).toBe(3)
    expect(body(result)).toMatchObject({ kind: mode === 'partial' ? 'published-with-error' : 'unknown', requestedSessionId: 'requested', workspace: { workspace: { workspaceId: 'ws' }, created: true } })
    if (mode === 'partial') expect(body(result).sessionId).toBe('published')
    expect(operations().slice(-2)).toEqual([{ method: 'createWorkspace', args: ['/host/project'] }, { method: 'createSession', args: [{ workspaceId: 'ws', sessionId: 'requested' }] }])
  }
  expect(operations()).toHaveLength(6)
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

test('Session fork forwards the exact source id, optional cut and AbortSignal without opening either Session', () => {
  for (const [flags, options] of [
    [[], {}],
    [['--at-seq', '0'], { atSeq: 0 }],
    [['--at-seq', '12'], { atSeq: 12 }],
  ]) {
    const result = run(['session', 'fork', 'one', ...flags])
    expect(result.status, result.stdout + result.stderr).toBe(0)
    expect(body(result)).toEqual({ kind: 'committed', value: { sessionId: 'forked' } })
    expect(operations().at(-1)).toEqual({ method: 'forkSession', args: ['one', options, true] })
  }
  expect(operations()).toEqual([
    { method: 'forkSession', args: ['one', {}, true] },
    { method: 'forkSession', args: ['one', { atSeq: 0 }, true] },
    { method: 'forkSession', args: ['one', { atSeq: 12 }, true] },
  ])
  expect(scene.calls().filter(row => ['openSession', 'listWorkspaces'].includes(row.method))).toEqual([])
})

test('Session fork validates its source id and sequence before attaching', () => {
  for (const args of [
    ['session', 'fork', ' '],
    ['session', 'fork', 'one', '--at-seq', '-1'],
    ['session', 'fork', 'one', '--at-seq', '1.5'],
    ['session', 'fork', 'one', '--at-seq', 'abc'],
  ]) {
    const result = run(args)
    expect(result.status, args.join(' ') + result.stdout + result.stderr).toBe(2)
    expect(body(result)).toMatchObject({ kind: 'error', code: 'CTL_INVALID_INPUT' })
  }
  expect(scene.calls()).toEqual([])
})

test('a missing forkSession returns CTL_SDK_CAPABILITY without disturbing existing Session routes', () => {
  const fork = run(['session', 'fork', 'one'], { FIXTURE_FORK: 'missing' })
  expect(fork.status, fork.stdout + fork.stderr).toBe(4)
  expect(body(fork)).toEqual({ kind: 'unsupported', code: 'CTL_SDK_CAPABILITY', message: 'Installed Native Client does not support forkSession' })
  const list = run(['session', 'list'], { FIXTURE_FORK: 'missing' })
  expect(list.status, list.stdout + list.stderr).toBe(0)
  expect(body(list)).toMatchObject({ kind: 'ok', value: [{ sessionId: 'one' }] })
  expect(operations()).toEqual([{ method: 'listSessions', args: [] }])
  expect(scene.calls().filter(row => row.method === 'attach')).toHaveLength(2)
})

test('fork preserves partial, unknown and rejected outcomes without retry or Session open', () => {
  for (const [mode, exit, receipt] of [
    ['partial', 3, { kind: 'published-with-error', sessionId: 'forked-partial', workspaceId: 'ws-partial', code: 'session/fork-workspace-attach-failed', message: 'Forked Session published without a Workspace attachment' }],
    ['unknown', 3, { kind: 'unknown', code: 'gateway/internal', message: 'Reply lost' }],
    ['rejected', 1, { kind: 'rejected', code: 'session/not-found', message: 'Not found' }],
  ]) {
    const result = run(['session', 'fork', 'one'], { FIXTURE_FORK: mode })
    expect(result.status, result.stdout + result.stderr).toBe(exit)
    expect(body(result)).toEqual(receipt)
  }
  expect(operations()).toEqual(Array(3).fill({ method: 'forkSession', args: ['one', {}, true] }))
  expect(scene.calls().filter(row => ['openSession', 'listWorkspaces'].includes(row.method))).toEqual([])
})

test('stdout EPIPE after fork preserves the complete committed or partial receipt', async () => {
  for (const [env, exit, receipt] of [
    [{ FIXTURE_FORK: 'wait-input' }, 0, { kind: 'committed', value: { sessionId: 'forked' } }],
    [{ FIXTURE_FORK: 'wait-input', FIXTURE_FORK_RESULT: 'partial' }, 3, { kind: 'published-with-error', sessionId: 'forked-partial', workspaceId: 'ws-partial', code: 'session/fork-workspace-attach-failed', message: 'Forked Session published without a Workspace attachment' }],
  ]) {
    const start = scene.calls().length
    const child = scene.start(['--config', scene.config, '--json', 'session', 'fork', 'one'], env)
    const exited = once(child, 'close')
    let stderr = ''
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk })
    try {
      const deadline = Date.now() + 3000
      while (!scene.calls().slice(start).some(row => row.method === 'forkSession')) {
        if (child.exitCode !== null || child.signalCode !== null || Date.now() >= deadline) throw Error('fork not reached: ' + stderr)
        await delay(10)
      }
      child.stdout.destroy()
      child.stdin.end('release')
      const [code, signal] = await Promise.race([exited, delay(3000, undefined, { ref: false }).then(() => { throw Error('fork not settled: ' + stderr) })])
      expect(code, stderr).toBe(exit)
      expect(signal).toBeNull()
      expect(stderr).toContain('EPIPE')
      expect(stderr.split('\n').filter(line => line.startsWith('{')).map(JSON.parse)).toContainEqual(receipt)
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
      await exited
    }
  }
}, 8000)

test('SIGINT during fork propagates the AbortSignal and preserves unknown over the signal exit', async () => {
  const start = scene.calls().length
  const child = scene.start(['--config', scene.config, '--json', 'session', 'fork', 'one'], { FIXTURE_FORK: 'wait-abort' })
  const exited = once(child, 'close')
  let stdout = '', stderr = ''
  child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk })
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk })
  try {
    const deadline = Date.now() + 3000
    while (!scene.calls().slice(start).some(row => row.method === 'forkSession')) {
      if (child.exitCode !== null || child.signalCode !== null || Date.now() >= deadline) throw Error('fork not reached: ' + stderr)
      await delay(10)
    }
    scene.interrupt(child)
    const [code, signal] = await Promise.race([exited, delay(3000, undefined, { ref: false }).then(() => { throw Error('fork not settled: ' + stderr) })])
    expect(code, stdout + stderr).toBe(3)
    expect(signal).toBeNull()
    expect(JSON.parse(stdout)).toMatchObject({ kind: 'unknown' })
    expect(scene.calls().slice(start).map(row => row.method)).toEqual(['attach', 'forkSession', 'fork.aborted', 'close'])
    expect(scene.calls().slice(start)[1].args).toEqual(['one', {}, true])
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    await exited
  }
}, 8000)

test('a rejected Session after Workspace commit retains the complete Workspace receipt on stdout EPIPE', async () => {
  const path = '/host/project'
  const child = scene.start(['--config', scene.config, '--json', 'session', 'create', '--cwd', path, '--id', 'requested'], { FIXTURE_CREATE: 'rejected-after-input' })
  const exited = once(child, 'close')
  let stderr = ''
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk })
  try {
    const deadline = Date.now() + 3000
    while (!operations().some(row => row.method === 'createSession')) {
      if (child.exitCode !== null || child.signalCode !== null || Date.now() >= deadline) throw Error('Session creation not reached: ' + stderr)
      await delay(10)
    }
    child.stdout.destroy()
    child.stdin.end('release')
    const [code, signal] = await Promise.race([exited, delay(3000, undefined, { ref: false }).then(() => { throw Error('Session creation not settled: ' + stderr) })])
    expect(code, stderr).toBe(1)
    expect(signal).toBeNull()
    expect(stderr).toContain('EPIPE')
    expect(stderr.split('\n').filter(line => line.startsWith('{')).map(JSON.parse)).toContainEqual({
      kind: 'rejected', code: 'session/id-conflict', message: 'Session id already exists',
      workspace: { workspace: { workspaceId: 'ws', path, title: 'Project' }, created: true },
    })
    expect(scene.calls()).toEqual([
      expect.objectContaining({ method: 'attach' }),
      { method: 'createWorkspace', args: [path] },
      { method: 'createSession', args: [{ workspaceId: 'ws', sessionId: 'requested' }] },
      { method: 'close', args: [] },
    ])
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    await exited
  }
}, 8000)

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
    { method: 'listWorkspaces', args: [] },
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
    expect(scene.calls().map(row => row.method)).toEqual(['attach', 'listWorkspaces', 'openSession', 'rename', 'session.close', 'close'])
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    await exited
  }
}, 8000)

test('archived Sessions refuse every ordinary targeted write before opening, but remain readable and allow explicit controls', () => {
  const writes = [
    ['session', 'send', 'old', 'text'], ['session', 'rename', 'old', 'title'],
    ['queue', 'edit', 'old', 'item', 'text'], ['queue', 'remove', 'old', 'item'], ['queue', 'steer', 'old', 'item'],
    ['model', 'set', 'old', 'p', 'm'], ['preset', 'set', 'old', 'standard'],
    ['permission', 'set', 'old', 'ask'], ['plan', 'set', 'old', 'on'], ['command', 'run', 'old', '/inspect'],
  ]
  for (const args of writes) {
    const result = run(args)
    expect(result.status, args.join(' ') + result.stdout + result.stderr).toBe(1)
    expect(body(result)).toMatchObject({ kind: 'rejected', code: 'CTL_SESSION_ARCHIVED' })
  }
  expect(operations()).toEqual(Array(writes.length).fill({ method: 'listWorkspaces', args: [] }))
  const unavailable = run(['session', 'send', 'one', 'text'], { FIXTURE_WORKSPACES: 'unavailable' })
  expect(unavailable.status).toBe(4)
  expect(body(unavailable)).toMatchObject({ kind: 'unavailable', code: 'NATIVE_WORKSPACE_UNAVAILABLE' })
  expect(operations().at(-1)).toEqual({ method: 'listWorkspaces', args: [] })
  expect(operations()).toHaveLength(writes.length + 1)
  for (const args of [['session', 'read', 'old'], ['session', 'cancel', 'old'], ['job', 'stop', 'old', 'job'], ['session', 'unarchive', 'old']]) {
    const result = run(args)
    expect(result.status, result.stdout + result.stderr).toBe(0)
  }
  expect(operations().slice(writes.length + 1).map(row => row.method)).toEqual(['readSession', 'openSession', 'cancel', 'session.close', 'stopJob', 'setSessionArchived'])
})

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
    scene.interrupt(child)
    const [code, signal] = await Promise.race([exited, delay(3000, undefined, { ref: false }).then(() => { throw Error('rename not settled') })])
    expect(code, stdout + stderr).toBe(3)
    expect(signal).toBeNull()
    expect(JSON.parse(stdout)).toMatchObject({ kind: 'unknown' })
    expect(scene.calls().map(row => row.method)).toEqual(['attach', 'listWorkspaces', 'openSession', 'rename', 'close', 'rename.settled', 'session.close'])
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    await exited
  }
}, 8000)

test('workspace list filters exact Host paths and projects session counts while preserving global sets', () => {
  const exact = run(['workspace', 'list', '--path', '/host/project'])
  expect(exact.status, exact.stdout + exact.stderr).toBe(0)
  expect(body(exact)).toEqual({ kind: 'ok', value: {
    items: [{ workspaceId: 'ws', path: '/host/project', title: 'Project', sessionIds: ['one'] }],
    archivedSessionIds: ['old'], pinnedSessionIds: ['one'],
  } })
  for (const path of ['/host/PROJECT', '/host/project/', '/host/project/../project']) {
    const miss = run(['workspace', 'list', '--path', path])
    expect(miss.status, miss.stdout + miss.stderr).toBe(0)
    expect(body(miss)).toEqual({ kind: 'ok', value: { items: [], archivedSessionIds: ['old'], pinnedSessionIds: ['one'] } })
  }
  const projected = run(['workspace', 'list', '--no-sessions'])
  expect(projected.status, projected.stdout + projected.stderr).toBe(0)
  expect(body(projected)).toEqual({ kind: 'ok', value: {
    items: [{ workspaceId: 'ws', path: '/host/project', title: 'Project', sessionCount: 1 }],
    archivedSessionIds: ['old'], pinnedSessionIds: ['one'],
  } })
  expect(body(run(['workspace', 'list', '--path', '/host/project', '--no-sessions']))).toEqual(body(projected))
  expect(body(run(['workspace', 'list', '--path', '/host/missing', '--no-sessions']))).toEqual({
    kind: 'ok', value: { items: [], archivedSessionIds: ['old'], pinnedSessionIds: ['one'] },
  })
  expect(body(run(['workspace', 'list', '--no-sessions'], { FIXTURE_OBSERVATION: '1' })).value.items).toEqual([
    { workspaceId: 'ws', path: '/host/project', title: 'Project', sessionCount: 3 },
  ])
  expect(operations()).toEqual(Array(8).fill({ method: 'listWorkspaces', args: [] }))
  const before = scene.calls().length
  for (const path of ['relative', '']) {
    const invalid = run(['workspace', 'list', '--path', path])
    expect(invalid.status, invalid.stdout + invalid.stderr).toBe(2)
    expect(body(invalid)).toMatchObject({ kind: 'error', code: 'CTL_INVALID_INPUT' })
  }
  expect(scene.calls()).toHaveLength(before)
})

test('workspace list and create preserve optional environment metadata when supplied and omit it otherwise', () => {
  const plainProjected = run(['workspace', 'list', '--no-sessions'])
  expect(plainProjected.status, plainProjected.stdout + plainProjected.stderr).toBe(0)
  expect(body(plainProjected).value.items[0]).not.toHaveProperty('environmentId')
  expect(body(plainProjected).value.items[0]).not.toHaveProperty('additionalPaths')
  const envList = run(['workspace', 'list'], { FIXTURE_WORKSPACE_ENV: '1' })
  expect(envList.status, envList.stdout + envList.stderr).toBe(0)
  expect(body(envList)).toEqual({ kind: 'ok', value: {
    items: [{
      workspaceId: 'ws', path: '/host/project', title: 'Project', sessionIds: ['one'],
      environmentId: 'env-ws', additionalPaths: ['/host/extra-a', '/host/extra-b'],
    }],
    archivedSessionIds: ['old'], pinnedSessionIds: ['one'],
  } })
  const envProjected = run(['workspace', 'list', '--no-sessions'], { FIXTURE_WORKSPACE_ENV: '1' })
  expect(envProjected.status, envProjected.stdout + envProjected.stderr).toBe(0)
  expect(body(envProjected)).toEqual({ kind: 'ok', value: {
    items: [{
      workspaceId: 'ws', path: '/host/project', title: 'Project',
      environmentId: 'env-ws', additionalPaths: ['/host/extra-a', '/host/extra-b'], sessionCount: 1,
    }],
    archivedSessionIds: ['old'], pinnedSessionIds: ['one'],
  } })
  expect(body(run(['workspace', 'list', '--path', '/host/project', '--no-sessions'], { FIXTURE_WORKSPACE_ENV: '1' }))).toEqual(body(envProjected))
  const plainCreated = run(['workspace', 'create', '/host/new'])
  expect(body(plainCreated)).toEqual({ kind: 'committed', value: {
    workspace: { workspaceId: 'ws', path: '/host/new', title: 'Project' }, created: true,
  } })
  const envCreated = run(['workspace', 'create', '/host/new'], { FIXTURE_WORKSPACE_ENV: '1' })
  expect(body(envCreated)).toEqual({ kind: 'committed', value: {
    workspace: { workspaceId: 'ws', path: '/host/new', title: 'Project', environmentId: 'env-ws' }, created: true,
  } })
})

test('workspace env update replaces the saved directory list with verbatim ordered paths', () => {
  const resources = paths => paths.map(path => ({ kind: 'dir', path }))
  const updated = run(['workspace', 'env', 'update', 'env-ws', '/host/main', '/host/extra'])
  expect(updated.status, updated.stdout + updated.stderr).toBe(0)
  expect(body(updated)).toEqual({ kind: 'committed', value: {
    environmentId: 'env-ws', resources: resources(['/host/main', '/host/extra']),
  } })
  expect(operations()).toEqual([{
    method: 'updateWorkspaceEnvironment',
    args: ['env-ws', resources(['/host/main', '/host/extra'])],
  }])
  const start = scene.calls().length
  const literal = run(['workspace', 'env', 'update', 'env-ws', '/host/a', '/host/../b', '/host/a'])
  expect(literal.status, literal.stdout + literal.stderr).toBe(0)
  expect(body(literal)).toEqual({ kind: 'committed', value: {
    environmentId: 'env-ws', resources: resources(['/host/a', '/host/../b', '/host/a']),
  } })
  expect(scene.calls().slice(start).filter(row => row.method === 'updateWorkspaceEnvironment').map(row => row.args))
    .toEqual([['env-ws', resources(['/host/a', '/host/../b', '/host/a'])]])
})

test('workspace env update preserves rejected, unknown and unavailable receipts without retry', () => {
  for (const [mode, exit] of [['rejected', 1], ['unknown', 3], ['unavailable', 4]]) {
    const start = scene.calls().length
    const result = run(['workspace', 'env', 'update', 'env-ws', '/host/main'], { FIXTURE_WORKSPACE_ENV_RESULT: mode })
    expect(result.status, result.stdout + result.stderr).toBe(exit)
    expect(body(result).kind).toBe(mode)
    expect(scene.calls().slice(start).map(row => row.method))
      .toEqual(['attach', 'updateWorkspaceEnvironment', 'close'])
  }
})

test('workspace env check forwards candidate paths and AbortSignal to the Host without local absolute-path filtering', () => {
  const checked = run(['workspace', 'env', 'check', '/host/main', '/host/missing', '.'])
  expect(checked.status, checked.stdout + checked.stderr).toBe(0)
  expect(body(checked)).toEqual({ kind: 'ok', value: {
    unavailable: [{ kind: 'dir', path: '/host/missing' }, { kind: 'dir', path: '.' }],
  } })
  const resources = [
    { kind: 'dir', path: '/host/main' }, { kind: 'dir', path: '/host/missing' }, { kind: 'dir', path: '.' },
  ]
  expect(operations()).toEqual([{ method: 'checkWorkspaceEnvironmentResources', args: [resources, true] }])
  const start = scene.calls().length
  const empty = run(['workspace', 'env', 'check'])
  expect(empty.status, empty.stdout + empty.stderr).toBe(0)
  expect(body(empty)).toEqual({ kind: 'ok', value: { unavailable: [] } })
  expect(scene.calls().slice(start).map(row => row.method))
    .toEqual(['attach', 'checkWorkspaceEnvironmentResources', 'close'])
  expect(scene.calls().slice(start).find(row => row.method === 'checkWorkspaceEnvironmentResources').args)
    .toEqual([[], true])
})

test('workspace env rejects blank ids and paths or local relative paths before attach', () => {
  for (const args of [
    ['workspace', 'env', 'update', '', '/host/main'],
    ['workspace', 'env', 'update', '   ', '/host/main'],
    ['workspace', 'env', 'update', 'env-ws', ''],
    ['workspace', 'env', 'update', 'env-ws', '   '],
    ['workspace', 'env', 'update', 'env-ws', '/host/main', ''],
    ['workspace', 'env', 'update', 'env-ws', 'relative'],
    ['workspace', 'env', 'check', ''],
    ['workspace', 'env', 'check', '   '],
    ['workspace', 'env', 'check', '/host/main', ''],
  ]) {
    const result = run(args)
    expect(result.status, args.join(' ')).toBe(2)
    expect(body(result)).toMatchObject({ kind: 'error', code: 'CTL_INVALID_INPUT' })
  }
  expect(scene.calls()).toEqual([])
})

test('workspace env rejects a NUL directory path before attach', () => {
  const cli = resolve('dist/cli.js')
  const badPath = '/host/bad\u0000path'
  const source = `process.argv = [process.argv[0], ${JSON.stringify(cli)}, '--config', ${JSON.stringify(scene.config)}, '--json', 'workspace', 'env', 'check', ${JSON.stringify(badPath)}]; await import(${JSON.stringify(pathToFileURL(cli).href)})`
  const env = Object.fromEntries(Object.entries(scene.env).filter(([, value]) => value !== undefined))
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', source], { env, encoding: 'utf8', timeout: 15_000 })
  expect(result.error).toBeUndefined()
  expect(result.status, result.stdout + result.stderr).toBe(2)
  expect(JSON.parse(result.stdout)).toMatchObject({ kind: 'error', code: 'CTL_INVALID_INPUT' })
  expect(scene.calls()).toEqual([])
})

test('workspace env capabilities fail closed on API 1 and missing SDK methods without business RPC', () => {
  for (const [args, env] of [
    [['workspace', 'env', 'update', 'env-ws', '/host/main'], { FIXTURE_API_VERSION: '1' }],
    [['workspace', 'env', 'check', '/host/main'], { FIXTURE_API_VERSION: '1' }],
    [['workspace', 'env', 'update', 'env-ws', '/host/main'], { FIXTURE_WORKSPACE_ENV_METHODS: 'missing-update' }],
    [['workspace', 'env', 'check', '/host/main'], { FIXTURE_WORKSPACE_ENV_METHODS: 'missing-check' }],
    [['workspace', 'env', 'update', 'env-ws', '/host/main'], { FIXTURE_WORKSPACE_ENV_METHODS: 'missing' }],
    [['workspace', 'env', 'check', '/host/main'], { FIXTURE_WORKSPACE_ENV_METHODS: 'missing' }],
  ]) {
    const start = scene.calls().length
    const result = run(args, env)
    expect(result.status, result.stdout + result.stderr).toBe(4)
    expect(body(result)).toMatchObject({ kind: 'unsupported', code: 'CTL_SDK_CAPABILITY' })
    const calls = scene.calls().slice(start)
    expect(calls.map(row => row.method)).toEqual(['attach', 'close'])
    expect(calls.some(row => ['updateWorkspaceEnvironment', 'checkWorkspaceEnvironmentResources'].includes(row.method))).toBe(false)
  }
})

test('session create --title renames the actual committed Session with Host-normalized fields', () => {
  const result = run(['session', 'create', '--title', '  raw title  ', '--id', 'requested'], { FIXTURE_CREATE_ID: 'reused-blank', FIXTURE_RENAME: 'normalize' })
  expect(result.status, result.stdout + result.stderr).toBe(0)
  expect(body(result)).toEqual({ kind: 'committed', value: { sessionId: 'reused-blank', title: 'Normalized title', seq: 9 } })
  expect(operations()).toEqual([
    { method: 'createSession', args: [{ sessionId: 'requested' }] },
    { method: 'listWorkspaces', args: [] },
    { method: 'openSession', args: ['reused-blank'] },
    { method: 'rename', args: ['  raw title  '] },
    { method: 'session.close', args: [] },
  ])
})

test('session create --cwd --title keeps the workspace receipt and renames only after commit', () => {
  const path = '/host/project'
  const result = run(['session', 'create', '--cwd', path, '--title', 'titled', '--id', 'requested'], {
    FIXTURE_WORKSPACE: 'existing', FIXTURE_CREATE_ID: 'actual-id', FIXTURE_RENAME: 'normalize',
  })
  expect(result.status, result.stdout + result.stderr).toBe(0)
  expect(body(result)).toEqual({
    kind: 'committed', value: { sessionId: 'actual-id', title: 'Normalized title', seq: 9 },
    workspace: { workspace: { workspaceId: 'ws', path, title: 'Project' }, created: false },
  })
  expect(operations()).toEqual([
    { method: 'createWorkspace', args: [path] },
    { method: 'createSession', args: [{ workspaceId: 'ws', sessionId: 'requested' }] },
    { method: 'listWorkspaces', args: [] },
    { method: 'openSession', args: ['actual-id'] },
    { method: 'rename', args: ['titled'] },
    { method: 'session.close', args: [] },
  ])
})

test('session create --title rejects a blank title before attach', () => {
  for (const title of ['', '   ', '\t\n']) {
    const result = run(['session', 'create', '--title', title])
    expect(result.status, result.stdout + result.stderr).toBe(2)
    expect(body(result)).toMatchObject({ kind: 'error', code: 'CTL_INVALID_INPUT' })
  }
  expect(scene.calls()).toEqual([])
})

test('session create --title never renames after a non-committed create', () => {
  for (const [mode, exit, kind] of [['rejected', 1, 'rejected'], ['partial', 3, 'published-with-error'], ['unknown', 3, 'unknown']]) {
    const result = run(['session', 'create', '--title', 'titled', '--id', 'requested'], { FIXTURE_CREATE: mode })
    expect(result.status, result.stdout + result.stderr).toBe(exit)
    const output = body(result)
    expect(output.kind).toBe(kind)
    expect(output).not.toHaveProperty('phase')
    expect(output).not.toHaveProperty('creation')
  }
  const withCwd = run(['session', 'create', '--cwd', '/host/project', '--title', 'titled'], { FIXTURE_CREATE: 'partial' })
  expect(withCwd.status).toBe(3)
  expect(body(withCwd)).toMatchObject({
    kind: 'published-with-error', workspace: { workspace: { workspaceId: 'ws' }, created: true },
  })
  expect(body(withCwd)).not.toHaveProperty('phase')
  expect(operations().filter(row => ['listWorkspaces', 'openSession', 'rename'].includes(row.method))).toEqual([])
  expect(operations().filter(row => row.method === 'createSession')).toHaveLength(4)
})

test('session create --title keeps the creation receipt when archive admission refuses rename', () => {
  const denied = run(['session', 'create', '--title', 'titled'], { FIXTURE_ARCHIVED_CREATE: 'created' })
  expect(denied.status, denied.stdout + denied.stderr).toBe(1)
  expect(body(denied)).toEqual({
    kind: 'rejected', code: 'CTL_SESSION_ARCHIVED', message: 'Session is archived; unarchive it before writing.',
    phase: 'rename', sessionId: 'created', creation: { kind: 'committed', value: { sessionId: 'created' } },
  })
  const unavailable = run(['session', 'create', '--title', 'titled'], { FIXTURE_WORKSPACES: 'unavailable' })
  expect(unavailable.status, unavailable.stdout + unavailable.stderr).toBe(4)
  expect(body(unavailable)).toEqual({
    kind: 'unavailable', code: 'NATIVE_WORKSPACE_UNAVAILABLE', message: 'No current registry',
    phase: 'rename', sessionId: 'created', creation: { kind: 'committed', value: { sessionId: 'created' } },
  })
  expect(operations()).toEqual([
    { method: 'createSession', args: [{}] },
    { method: 'listWorkspaces', args: [] },
    { method: 'createSession', args: [{}] },
    { method: 'listWorkspaces', args: [] },
  ])
})

test('session create --title returns rename failures with phase and the original creation receipt', () => {
  for (const [mode, exit, receipt] of [
    ['rejected', 1, { kind: 'rejected', code: 'session/not-found', message: 'Not found' }],
    ['unavailable', 4, { kind: 'unavailable', code: 'NATIVE_SESSION_UNAVAILABLE', message: 'Rename unavailable' }],
    ['unknown', 3, { kind: 'unknown', code: 'gateway/internal', message: 'Reply lost' }],
  ]) {
    const result = run(['session', 'create', '--title', 'titled'], { FIXTURE_RENAME: mode })
    expect(result.status, result.stdout + result.stderr).toBe(exit)
    expect(body(result)).toEqual({
      ...receipt, phase: 'rename', sessionId: 'created',
      creation: { kind: 'committed', value: { sessionId: 'created' } },
    })
    expect(operations().slice(-3)).toEqual([
      { method: 'openSession', args: ['created'] },
      { method: 'rename', args: ['titled'] },
      { method: 'session.close', args: [] },
    ])
  }
  const withCwd = run(['session', 'create', '--cwd', '/host/project', '--title', 'titled'], { FIXTURE_RENAME: 'rejected' })
  expect(body(withCwd)).toEqual({
    kind: 'rejected', code: 'session/not-found', message: 'Not found',
    phase: 'rename', sessionId: 'created',
    creation: { kind: 'committed', value: { sessionId: 'created' } },
    workspace: { workspace: { workspaceId: 'ws', path: '/host/project', title: 'Project' }, created: true },
  })
})

test('session create --title uses errorExit for a thrown rename without duplicating the cwd receipt', () => {
  const plain = run(['session', 'create', '--title', 'titled'], { FIXTURE_RENAME: 'throw' })
  expect(plain.status, plain.stdout + plain.stderr).toBe(4)
  expect(body(plain)).toEqual({
    kind: 'error', code: 'CTL_FAILED', message: 'Rename failed',
    phase: 'rename', sessionId: 'created', creation: { kind: 'committed', value: { sessionId: 'created' } },
  })
  const withCwd = run(['session', 'create', '--cwd', '/host/project', '--title', 'titled'], { FIXTURE_RENAME: 'throw' })
  expect(withCwd.status, withCwd.stdout + withCwd.stderr).toBe(4)
  expect(withCwd.stderr).toBe('')
  expect(body(withCwd)).toEqual({
    kind: 'error', code: 'CTL_FAILED', message: 'Rename failed',
    phase: 'rename', sessionId: 'created',
    creation: { kind: 'committed', value: { sessionId: 'created' } },
    workspace: { workspace: { workspaceId: 'ws', path: '/host/project', title: 'Project' }, created: true },
  })
})

test('session create --cwd still emits the committed workspace receipt when Session creation throws', () => {
  const result = run(['session', 'create', '--cwd', '/host/project', '--title', 'titled'], { FIXTURE_CREATE: 'throw' })
  expect(result.status, result.stdout + result.stderr).toBe(4)
  expect(body(result)).toEqual({ kind: 'error', code: 'CTL_FAILED', message: 'Session creation failed' })
  const dumped = result.stderr.split('\n').filter(line => line.startsWith('{')).map(JSON.parse)
  expect(dumped).toEqual([{
    kind: 'committed',
    value: { workspace: { workspaceId: 'ws', path: '/host/project', title: 'Project' }, created: true },
  }])
  expect(operations()).toEqual([
    { method: 'createWorkspace', args: ['/host/project'] },
    { method: 'createSession', args: [{ workspaceId: 'ws' }] },
  ])
})

test('session create --title keeps rename unknown exit 3 over SIGINT and retains creation', async () => {
  const child = scene.start(['--config', scene.config, '--json', 'session', 'create', '--title', 'new title'], { FIXTURE_RENAME: 'pending' })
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
    scene.interrupt(child)
    const [code, signal] = await Promise.race([exited, delay(3000, undefined, { ref: false }).then(() => { throw Error('rename not settled: ' + stderr) })])
    expect(code, stdout + stderr).toBe(3)
    expect(signal).toBeNull()
    expect(JSON.parse(stdout)).toEqual({
      kind: 'unknown', code: 'gateway/internal', message: 'Reply lost',
      phase: 'rename', sessionId: 'created', creation: { kind: 'committed', value: { sessionId: 'created' } },
    })
    expect(scene.calls().map(row => row.method)).toEqual(['attach', 'createSession', 'listWorkspaces', 'openSession', 'rename', 'close', 'rename.settled', 'session.close'])
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    await exited
  }
}, 8000)

test('stdout EPIPE after session create --title preserves a rejected rename creation receipt without --cwd', async () => {
  const child = scene.start(['--config', scene.config, '--json', 'session', 'create', '--title', 'new title'], { FIXTURE_RENAME: 'wait-input', FIXTURE_RENAME_RESULT: 'rejected' })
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
    const [code, signal] = await Promise.race([exited, delay(3000, undefined, { ref: false }).then(() => { throw Error('create --title not settled: ' + stderr) })])
    expect(code, stderr).toBe(1)
    expect(signal).toBeNull()
    expect(stderr).toContain('EPIPE')
    expect(stderr.split('\n').filter(line => line.startsWith('{')).map(JSON.parse)).toContainEqual({
      kind: 'rejected', code: 'session/not-found', message: 'Not found',
      phase: 'rename', sessionId: 'created', creation: { kind: 'committed', value: { sessionId: 'created' } },
    })
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    await exited
  }
}, 8000)

test('stdout EPIPE after a thrown rename keeps creation receipt and errorExit without --cwd', async () => {
  const child = scene.start(['--config', scene.config, '--json', 'session', 'create', '--title', 'new title'], { FIXTURE_RENAME: 'wait-input', FIXTURE_RENAME_RESULT: 'throw' })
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
    const [code, signal] = await Promise.race([exited, delay(3000, undefined, { ref: false }).then(() => { throw Error('thrown rename not settled: ' + stderr) })])
    expect(code, stderr).toBe(4)
    expect(signal).toBeNull()
    expect(stderr).toContain('EPIPE')
    expect(stderr.split('\n').filter(line => line.startsWith('{')).map(JSON.parse)).toContainEqual({
      kind: 'error', code: 'CTL_FAILED', message: 'Rename failed',
      phase: 'rename', sessionId: 'created', creation: { kind: 'committed', value: { sessionId: 'created' } },
    })
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    await exited
  }
}, 8000)

test('stdout EPIPE after session create --cwd --title preserves the workspace and creation receipt', async () => {
  const path = '/host/project'
  const child = scene.start(['--config', scene.config, '--json', 'session', 'create', '--cwd', path, '--title', 'new title'], { FIXTURE_RENAME: 'wait-input', FIXTURE_RENAME_RESULT: 'rejected' })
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
    const [code, signal] = await Promise.race([exited, delay(3000, undefined, { ref: false }).then(() => { throw Error('cwd create --title not settled: ' + stderr) })])
    expect(code, stderr).toBe(1)
    expect(signal).toBeNull()
    expect(stderr).toContain('EPIPE')
    expect(stderr.split('\n').filter(line => line.startsWith('{')).map(JSON.parse)).toContainEqual({
      kind: 'rejected', code: 'session/not-found', message: 'Not found',
      phase: 'rename', sessionId: 'created',
      creation: { kind: 'committed', value: { sessionId: 'created' } },
      workspace: { workspace: { workspaceId: 'ws', path, title: 'Project' }, created: true },
    })
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    await exited
  }
}, 8000)
