import { afterEach, beforeEach, expect, test } from 'vitest'
import { spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'
import { join, resolve } from 'node:path'
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { consumer } from './support/consumer.mjs'

let scene
beforeEach(() => { scene = consumer() })
afterEach(() => scene.close())
const methods = () => scene.calls().map(row => row.method)
const args = (extra) => ['--config', scene.config, 'session', 'interact', 'one', ...extra]

async function withInteraction(extra, env, action) {
  const child = scene.start(args(extra), { FIXTURE_INTERACT: 'none', ...env })
  const exited = once(child, 'close')
  const frames = []
  let stderr = ''
  let parseError
  createInterface({ input: child.stdout }).on('line', line => {
    try { frames.push(JSON.parse(line)) } catch (error) { parseError = error }
  })
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk })
  child.stdin.on('error', () => {})
  const wait = async (description, find) => {
    const deadline = Date.now() + 4000
    for (;;) {
      if (parseError) throw parseError
      const found = find()
      if (found) return found
      if (child.exitCode !== null || child.signalCode !== null || Date.now() >= deadline) {
        throw Error(description + ': ' + JSON.stringify(frames) + stderr)
      }
      await delay(10)
    }
  }
  const finish = async () => {
    const [code, signal] = await Promise.race([
      exited,
      delay(4000, undefined, { ref: false }).then(() => { throw Error('Interaction did not settle: ' + JSON.stringify(frames) + JSON.stringify(scene.calls()) + stderr) }),
    ])
    return { code, signal, frames, stderr }
  }
  const send = value => child.stdin.write(JSON.stringify(value) + '\n')
  try {
    await action({
      child, frames, send, finish,
      frame: (type, predicate = () => true) => wait(type, () => frames.find(x => x.type === type && predicate(x))),
      called: (method, predicate = () => true) => wait(method, () => scene.calls().find(x => x.method === method && predicate(x))),
    })
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    await exited
  }
}

// Synchronize on the SDK attach boundary and a later alive tick, then signal.
async function interruptPendingAttach(args, env, signal = 'SIGINT') {
  const start = scene.calls().length
  const child = scene.start(args, env)
  const exited = once(child, 'close')
  let stdout = ''
  let stderr = ''
  child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk })
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk })
  try {
    const deadline = Date.now() + 4000
    while (!scene.calls().slice(start).some(row => row.method === 'attach.alive')) {
      if (child.exitCode !== null || child.signalCode !== null || Date.now() >= deadline) {
        throw Error('Pending attach did not stay alive: ' + JSON.stringify(scene.calls().slice(start)) + stdout + stderr)
      }
      await delay(10)
    }
    expect(scene.calls().slice(start).some(row => row.method === 'attach.waiting')).toBe(true)
    scene.interrupt(child, signal)
    const [code, exitSignal] = await Promise.race([
      exited,
      delay(4000, undefined, { ref: false }).then(() => { throw Error('Pending attach did not settle: ' + stdout + stderr) }),
    ])
    return { code, signal: exitSignal, stdout, stderr, calls: scene.calls().slice(start) }
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    await exited
  }
}

const answer = (deliveryId, answers) => ({ type: 'question-answer', deliveryId, answers })
const select = (id, label) => ({ id, selected: [label] })

test('explicit Question deliveries can precede ready; only valid current answers reach the callback', async () => {
  await withInteraction(['--questions', '  literal  ', '--steer'], { FIXTURE_INTERACT: 'intent' }, async c => {
    const q = await c.frame('delivery')
    const ready = await c.frame('ready')
    expect(c.frames.indexOf(q)).toBeLessThan(c.frames.indexOf(ready))
    expect(q).toMatchObject({ kind: 'question', sessionId: 'one', questions: [{ id: 'q', detail: 'literal detail', header: 'Question' }, { id: 'permission', intent: { kind: 'approval', always: 'Always' } }, { id: 'plan', intent: { kind: 'plan-review', approve: 'Approve' } }] })
    expect(q).not.toHaveProperty('callId')
    expect(q).not.toHaveProperty('signal')
    expect(ready).toMatchObject({ sessionId: 'one', identity: { instanceId: 'instance' } })
    expect(await c.frame('prompt-result')).toMatchObject({ result: { kind: 'accepted', requestId: 'official-request' } })
    expect(await c.frame('request-id')).toMatchObject({ requestId: 'official-request' })
    const valid = [select('q', 'Proceed'), select('permission', 'Once'), { id: 'plan', selected: ['Keep planning'], custom: 'Revise this section' }]
    const invalid = [
      answer('foreign', valid),
      answer(q.deliveryId, [select('no-such-item', 'Proceed')]),
      answer(q.deliveryId, [select('q', 'Proceed'), ...valid]),
      answer(q.deliveryId, [valid[0], valid[1]]),
      { type: 'approval-response', deliveryId: q.deliveryId, outcome: 'allowed-once' },
    ]
    for (const input of invalid) c.send(input)
    await c.frame('answer-refused', x => x.deliveryId === 'foreign')
    c.child.stdin.write('not json\n')
    await c.frame('input-error')
    expect(c.frames.filter(x => x.type === 'answer-refused')).toHaveLength(invalid.length)
    expect(methods()).not.toContain('interaction.answer')
    c.send(answer(q.deliveryId, valid))
    await c.frame('answer-supplied')
    expect((await c.called('interaction.answer')).args).toEqual(['one', { answers: valid }])
    c.send(answer(q.deliveryId, valid))
    c.send({ type: 'close' })
    const result = await c.finish()
    expect(result.code, result.stderr).toBe(0)
    expect(result.frames.at(-1)).toMatchObject({ type: 'end', result: { kind: 'ok', value: { reason: 'closed' } } })
    expect(result.frames.filter(x => x.type === 'answer-supplied')).toHaveLength(1)
    expect(result.frames.filter(x => x.type === 'answer-refused').at(-1)).toMatchObject({ code: 'CTL_DELIVERY_UNAVAILABLE' })
    expect(scene.calls().find(x => x.method === 'interaction.attach').args).toEqual([true, false])
    expect(scene.calls().find(x => x.method === 'prompt').args).toEqual([[{ type: 'text', text: '  literal  ' }], 'steer', true])
    expect(methods().filter(x => ['prompt', 'interaction.answer', 'unsubscribe', 'session.close', 'close', 'cancel'].includes(x))).toEqual(['prompt', 'interaction.answer', 'unsubscribe', 'session.close', 'close'])
  })
})

test('timed and Approval DTOs retain official identity; revoke refuses a late answer', async () => {
  await withInteraction(['--questions', '--approvals'], { FIXTURE_INTERACT: 'peer-revoke' }, async c => {
    const q = await c.frame('delivery', x => x.kind === 'question')
    const approval = await c.frame('delivery', x => x.kind === 'approval')
    expect(approval).toMatchObject({ sessionId: 'one', callId: 'official-approval', toolName: 'bash', reason: 'Needs permission', displayReason: { en: 'Needs permission' } })
    expect(approval).not.toHaveProperty('signal')
    for (const outcome of ['unavailable', 'cancelled', 'always']) c.send({ type: 'approval-response', deliveryId: approval.deliveryId, outcome })
    await c.frame('answer-refused', x => x.deliveryId === approval.deliveryId)
    c.send({ type: 'approval-response', deliveryId: approval.deliveryId, outcome: 'rejected' })
    await c.frame('answer-supplied', x => x.deliveryId === approval.deliveryId)
    await c.frame('revoked', x => x.deliveryId === q.deliveryId)
    c.send(answer(q.deliveryId, [select('q', 'Proceed')]))
    await c.frame('answer-refused', x => x.deliveryId === q.deliveryId && x.code === 'CTL_DELIVERY_UNAVAILABLE')
    c.child.stdin.end()
    const result = await c.finish()
    expect(result.code, result.stderr).toBe(0)
    expect(result.frames.at(-1).result.value.reason).toBe('eof')
    expect(scene.calls().filter(x => x.method === 'interaction.answer').map(x => x.args)).toEqual([['one', 'rejected']])
    expect(methods()).not.toContain('prompt')
    expect(methods()).not.toContain('cancel')
  })
  await withInteraction(['--questions'], { FIXTURE_INTERACT: 'timed' }, async c => {
    const q = await c.frame('delivery')
    expect(q).toMatchObject({ timed: true, callId: 'official-question', sessionId: 'one' })
    scene.interrupt(c.child)
    expect((await c.finish()).code).toBe(130)
  })
  await withInteraction(['--approvals'], { FIXTURE_INTERACT: 'live' }, async c => {
    const offer = await c.frame('delivery', x => x.kind === 'approval')
    c.send({ type: 'approval-response', deliveryId: offer.deliveryId, outcome: 'allowed-once' })
    await c.frame('answer-supplied')
    await c.called('interaction.answer', row => row.args[1] === 'allowed-once')
    scene.interrupt(c.child, 'SIGTERM')
    const result = await c.finish()
    expect(result.code).toBe(143)
    expect(scene.calls().filter(x => x.method === 'interaction.answer').at(-1).args).toEqual(['one', 'allowed-once'])
  })
})

test('invalid startup and archived initial prompt do not open or dispatch', async () => {
  for (const extra of [[], ['--questions', '--stdin'], ['--questions', '--steer'], ['--questions', '--queue', '--steer', 'hello'], ['--questions', '   '], ['--questions', '--attachment', '{}']]) {
    const result = scene.run(args(extra))
    expect(result.status, result.stdout + result.stderr).toBe(2)
  }
  expect(methods()).toEqual([])
  const child = scene.start(['--config', scene.config, 'session', 'interact', 'old', '--questions', 'hello'])
  const [code] = await once(child, 'close')
  expect(code).toBe(1)
  expect(methods()).toEqual(['attach', 'interaction.attach', 'listWorkspaces', 'close'])
})

test('ordinary operations do not opt into callbacks; an attachment-only initial prompt preserves bytes', async () => {
  expect(scene.run(['--config', scene.config, 'session', 'status', 'one']).status).toBe(0)
  expect(methods()).not.toContain('interaction.attach')
  const file = join(scene.root, 'file.bin')
  writeFileSync(file, Buffer.from([0, 255, 10]))
  await withInteraction(['--approvals', '--attachment', JSON.stringify({ type: 'file', path: file })], { FIXTURE_INTERACT: 'none' }, async c => {
    await c.frame('prompt-result')
    c.send({ type: 'close' })
    expect((await c.finish()).code).toBe(0)
    expect(scene.calls().find(x => x.method === 'interaction.attach').args).toEqual([false, true])
    expect(scene.calls().find(x => x.method === 'prompt').args).toEqual([[{ type: 'file', name: 'file.bin', bytes: [0, 255, 10] }], 'queue', true])
  })
})

test('EOF during attach or open settles only local ownership; signals retain minted unknown receipts', async () => {
  await withInteraction(['--questions', 'hello'], { FIXTURE_INTERACT: 'attach-pending' }, async c => {
    await c.called('attach.waiting')
    c.child.stdin.end()
    const result = await c.finish()
    expect(result.code, result.stderr).toBe(0)
    expect(result.frames.at(-1).result.value.reason).toBe('eof')
    expect(methods()).toContain('attach.aborted')
    expect(methods()).not.toContain('openSession')
  })
  await withInteraction(['--questions', 'hello'], { FIXTURE_OPEN: 'pending' }, async c => {
    await c.called('openSession')
    c.child.stdin.end()
    expect((await c.finish()).code).toBe(0)
    expect(methods()).toContain('open.settled')
    expect(methods()).not.toContain('prompt')
  })
  await withInteraction(['--questions', 'hello'], { FIXTURE_PROMPT: 'wait-abort' }, async c => {
    await c.called('prompt')
    scene.interrupt(c.child, 'SIGTERM')
    const result = await c.finish()
    expect(result.code, result.stderr).toBe(3)
    expect(result.frames.at(-1).result).toMatchObject({ kind: 'unknown', requestId: 'official-request' })
    expect(result.frames.find(x => x.type === 'prompt-result').result).toMatchObject({ kind: 'unknown', requestId: 'official-request' })
  })
})

test('pending attach keeps non-interact commands alive for SIGINT/SIGTERM and dispatches no business action', async () => {
  for (const [signal, expected] of [['SIGINT', 130], ['SIGTERM', 143]]) {
    const result = await interruptPendingAttach(
      ['--config', scene.config, '--json', 'session', 'status', 'one'],
      { FIXTURE_INTERACT: 'attach-pending' }, signal)
    expect(result.code, result.stderr).toBe(expected)
    expect(result.signal).toBeNull()
    expect(result.stderr).toBe('')
    const methods = result.calls.map(row => row.method)
    expect(methods).toContain('attach.waiting')
    expect(methods).toContain('attach.aborted')
    expect(methods).not.toContain('readSessionState')
    expect(methods).not.toContain('close')
    const lines = result.stdout.trimEnd().split('\n')
    expect(lines).toHaveLength(1)
    expect(JSON.parse(lines[0])).toMatchObject({ kind: 'error', code: 'NATIVE_CLIENT_CLOSED', message: 'Attach aborted' })
  }
})

test('doctor keeps its error envelope and local facts when interrupted during pending attach', async () => {
  const result = await interruptPendingAttach(
    ['--config', scene.config, '--json', 'doctor'], { FIXTURE_INTERACT: 'attach-pending' }, 'SIGINT')
  expect(result.code, result.stderr).toBe(130)
  expect(result.signal).toBeNull()
  const lines = result.stdout.trimEnd().split('\n')
  expect(lines).toHaveLength(1)
  expect(JSON.parse(lines[0])).toMatchObject({
    kind: 'error', code: 'NATIVE_CLIENT_CLOSED', message: 'Attach aborted',
    value: {
      configPath: scene.config, profile: scene.profile, dshHome: scene.dshHome, dshAnchor: scene.anchor, apiVersion: 2,
      nativeCapabilities: { baseline: 'not-verified' },
    },
  })
  expect(result.calls.map(row => row.method)).toContain('attach.aborted')
})

test('late-resolved attach after abort closes exactly once without status or action and restores DSH_HOME', async () => {
  const previousHome = join(scene.root, 'previous-home')
  const result = await interruptPendingAttach(
    ['--config', scene.config, '--dsh-home', scene.dshHome, '--json', 'session', 'status', 'one'],
    { FIXTURE_ATTACH: 'late-success', DSH_HOME: previousHome }, 'SIGINT')
  expect(result.code, result.stderr).toBe(130)
  expect(result.signal).toBeNull()
  const methods = result.calls.map(row => row.method)
  expect(methods).toContain('attach.aborted')
  expect(methods.filter(method => method === 'close.attempt')).toHaveLength(1)
  expect(methods.filter(method => method === 'close')).toHaveLength(1)
  expect(methods).not.toContain('status')
  expect(methods).not.toContain('readSessionState')
  expect(result.calls.find(row => row.method === 'close.attempt').args).toEqual([scene.dshHome])
  expect(result.calls.find(row => row.method === 'exit.dshHome').args).toEqual([previousHome])
  const lines = result.stdout.trimEnd().split('\n')
  expect(lines).toHaveLength(1)
  expect(JSON.parse(lines[0])).toMatchObject({ kind: 'error' })
  expect(result.stderr).toBe('')
})

test('late-resolved attach preserves cleanupFailure after interruption', async () => {
  const previousHome = join(scene.root, 'previous-home')
  const result = await interruptPendingAttach(
    ['--config', scene.config, '--dsh-home', scene.dshHome, '--json', 'session', 'status', 'one'],
    { FIXTURE_ATTACH: 'late-cleanup-error', DSH_HOME: previousHome }, 'SIGTERM')
  expect(result.code, result.stderr).toBe(143)
  expect(result.signal).toBeNull()
  const methods = result.calls.map(row => row.method)
  expect(methods).toContain('attach.aborted')
  expect(methods.filter(method => method === 'close.attempt')).toHaveLength(1)
  expect(methods).not.toContain('status')
  expect(methods).not.toContain('readSessionState')
  expect(result.calls.find(row => row.method === 'exit.dshHome').args).toEqual([previousHome])
  const cleanupLine = result.stderr.split('\n').find(line => line.startsWith('Client cleanup failed: '))
  expect(cleanupLine, result.stderr).toBeDefined()
  expect(JSON.parse(cleanupLine.slice('Client cleanup failed: '.length))).toMatchObject({
    kind: 'error', code: 'CTL_FAILED', message: 'secret-sentinel',
  })
  const lines = result.stdout.trimEnd().split('\n')
  expect(lines).toHaveLength(1)
  expect(JSON.parse(lines[0])).toMatchObject({ kind: 'error' })
})

test('normal attach clears the keepalive before the action and exits promptly', () => {
  const started = Date.now()
  const result = scene.run(['--config', scene.config, '--json', 'session', 'status', 'one'])
  expect(result.status, result.stdout + result.stderr).toBe(0)
  expect(Date.now() - started).toBeLessThan(5000)
  expect(scene.calls().map(row => row.method)).toEqual(['attach', 'readSessionState', 'close'])
}, 20_000)

test('broken stdout after an accepted prompt preserves the receipt without reporting stream success', async () => {
  await withInteraction(['--questions', 'hello'], {}, async c => {
    await c.frame('prompt-result')
    c.child.stdout.destroy()
    c.child.stdin.write('bad input\n')
    const result = await c.finish()
    expect(result.code, result.stderr).toBe(4)
    expect(result.stderr).toContain('EPIPE')
    expect(result.stderr.split('\n').filter(x => x.startsWith('{')).map(JSON.parse)).toContainEqual({ kind: 'accepted', requestId: 'official-request' })
    expect(methods().filter(x => x === 'prompt')).toHaveLength(1)
    expect(methods()).toContain('session.close')
  })
  await withInteraction(['--questions', 'hello'], { FIXTURE_PROMPT: 'wait-abort' }, async c => {
    // A prior prompt trace belongs to a different process; synchronize on its actual frame.
    await c.frame('request-id')
    c.child.stdout.destroy()
    c.child.stdin.write('bad input\n')
    const result = await c.finish()
    expect(result.code, result.stderr).toBe(3)
    expect(result.stderr.split('\n').filter(x => x.startsWith('{')).map(JSON.parse)).toContainEqual({ kind: 'unknown', code: 'gateway/internal', message: 'Reply lost', requestId: 'official-request' })
    expect(methods().filter(x => x === 'prompt')).toHaveLength(2)
    expect(methods()).toContain('prompt.aborted')
  })
})

test('broken stdout preserves an explicit prompt refusal returned after interruption', async () => {
  await withInteraction(['--questions', 'hello'], { FIXTURE_PROMPT: 'reject-on-abort' }, async c => {
    await c.frame('request-id')
    c.child.stdout.destroy()
    c.child.stdin.write('bad input\n')
    const result = await c.finish()
    expect(result.code, result.stderr).toBe(1)
    expect(result.stderr).toContain('EPIPE')
    expect(methods().filter(x => ['prompt', 'prompt.aborted', 'session.close', 'close', 'cancel'].includes(x))).toEqual([
      'prompt', 'prompt.aborted', 'session.close', 'close',
    ])
    expect(methods().filter(x => x === 'unsubscribe')).toHaveLength(1)
    expect(result.stderr.split('\n').filter(x => x.startsWith('{')).map(JSON.parse)).toContainEqual({
      kind: 'rejected', code: 'session/prompt-rejected', message: 'Official refusal', requestId: 'official-request',
    })
  })
})

test('wrong delivery authority and synchronous stream loss cannot submit a prompt', async () => {
  for (const mode of ['foreign', 'missing-signal']) {
    await withInteraction(['--questions', 'hello'], { FIXTURE_INTERACT: mode }, async c => {
      const result = await c.finish()
      expect(result.code, result.stderr).toBe(4)
      expect(result.frames.at(-1).result).toMatchObject({ code: 'CTL_INTERACTION_AUTHORITY' })
      expect(result.frames.some(x => x.type === 'delivery')).toBe(false)
    })
  }
  await withInteraction(['--questions', 'hello'], { FIXTURE_INTERACT_STREAM: 'stale' }, async c => {
    const result = await c.finish()
    expect(result.code, result.stderr).toBe(4)
    expect(result.frames.at(-1).result).toMatchObject({ kind: 'stale', code: 'NATIVE_GENERATION_STALE' })
    expect(methods()).not.toContain('prompt')
  })
})

test('scope files preserve literal text and declarations on one owned handle without enabling callbacks', async () => {
  const prompt = join(scene.root, 'prompt.txt')
  const mcp = join(scene.root, 'mcp.json')
  const literal = '\ufeff  {{literal}}\r\n中文\n'
  const servers = [
    { name: 'local', command: '/bin/tool', args: ['  argument  '], env: [{ name: 'SECRET', value: 'secret-sentinel' }] },
    { name: 'remote', type: 'http', url: 'https://example.invalid/mcp', headers: [{ name: 'Authorization', value: 'secret-sentinel' }] },
  ]
  writeFileSync(prompt, literal)
  writeFileSync(mcp, JSON.stringify(servers))
  await withInteraction(['--system-prompt-file', prompt, '--mcp-servers-file', mcp], {}, async c => {
    await c.frame('ready')
    expect((await c.called('openSession')).args).toEqual(['one', { systemPromptAppend: literal, mcpServers: servers }])
    c.send({ type: 'close' })
    const result = await c.finish()
    expect(result.code, result.stderr).toBe(0)
    expect(JSON.stringify(result)).not.toContain('secret-sentinel')
    expect(methods()).not.toContain('prompt')
    expect(methods()).not.toContain('interaction.attach')
    expect(methods().filter(x => ['openSession', 'session.close', 'close'].includes(x))).toEqual(['openSession', 'session.close', 'close'])
  })
})

test('malformed local contribution files fail before attach; schema errors come from the SDK without echoing contents', () => {
  const path = join(scene.root, 'bad')
  for (const [flag, bytes] of [
    ['--system-prompt-file', ''],
    ['--system-prompt-file', Buffer.from([0xff])],
    ['--mcp-servers-file', '[]'],
    ['--mcp-servers-file', 'secret-sentinel'],
  ]) {
    writeFileSync(path, bytes)
    const result = scene.run(args([flag, path]))
    expect(result.status, result.stderr + result.stdout).toBe(2)
    expect(result.stderr + result.stdout).not.toContain('secret-sentinel')
  }
  expect(scene.run(args(['--system-prompt-file', join(scene.root, 'missing')])).status).toBe(2)
  expect(methods()).toEqual([])
  for (const bytes of [
    JSON.stringify([{ name: 'x', command: 'secret-sentinel', args: [], env: [{ name: 'X' }] }]),
    JSON.stringify([{ name: 'x', type: 'http', url: 'secret-sentinel' }]),
  ]) {
    writeFileSync(path, bytes)
    const result = scene.run(args(['--mcp-servers-file', path]))
    expect(result.status, result.stderr + result.stdout).toBe(2)
    expect(result.stderr + result.stdout).not.toContain('secret-sentinel')
    expect(JSON.parse(result.stdout)).toMatchObject({
      type: 'error', result: { kind: 'error', code: 'NATIVE_CLIENT_INVALID_INPUT', message: 'Scoped contribution acquisition failed.' },
    })
  }
  expect(methods()).toEqual(['attach', 'openSession', 'close', 'attach', 'openSession', 'close'])
})

test('contribution I/O errors keep errno and AbortError is not misreported as UTF-8', async () => {
  const directory = join(scene.root, 'contribution-dir')
  mkdirSync(directory)
  const failure = result => JSON.parse(result.stdout).result.message
  const missing = scene.run(args(['--system-prompt-file', join(scene.root, 'missing')]))
  expect(missing.status).toBe(2)
  expect(failure(missing)).toMatch(/ENOENT/)
  expect(failure(missing)).not.toMatch(/UTF-8/)
  const notFile = scene.run(args(['--system-prompt-file', directory]))
  expect(notFile.status).toBe(2)
  expect(failure(notFile)).toMatch(/not a regular file/)
  expect(failure(notFile)).not.toMatch(/UTF-8/)
  const invalid = join(scene.root, 'invalid-utf8.txt')
  writeFileSync(invalid, Buffer.from([0xff]))
  const malformed = scene.run(args(['--system-prompt-file', invalid]))
  expect(malformed.status).toBe(2)
  expect(failure(malformed)).toMatch(/UTF-8/)
  if (process.platform !== 'win32' && typeof process.getuid === 'function' && process.getuid() !== 0) {
    const unreadable = join(scene.root, 'unreadable.txt')
    writeFileSync(unreadable, 'secret-sentinel', { mode: 0o600 })
    chmodSync(unreadable, 0o000)
    try {
      const denied = scene.run(args(['--system-prompt-file', unreadable]))
      expect(denied.status).toBe(2)
      expect(failure(denied)).toMatch(/EACCES/)
      expect(failure(denied)).not.toContain('secret-sentinel')
    } finally {
      chmodSync(unreadable, 0o600)
    }
  }
  expect(methods()).toEqual([])
  const { readContributionOptions } = await import('../dist/contributions.js')
  const controller = new AbortController()
  controller.abort()
  await expect(readContributionOptions({ systemPromptFile: join(scene.root, 'missing') }, controller.signal))
    .rejects.toMatchObject({ name: 'AbortError' })
  expect(methods()).toEqual([])
})

test('stdin errors report sanitized error code/message with control characters escaped', () => {
  const script = `import { interaction } from ${JSON.stringify(pathToFileURL(resolve('dist/interaction.js')).href)}
const owner = interaction('one', { questions: true }, new AbortController().signal, () => {})
process.stdin.emit('error', Object.assign(new Error('read failed\\u001b[31m detail'), { code: 'EIO' }))
process.stdout.write(JSON.stringify(owner.result) + '\\n')
owner.dispose()
`
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8', timeout: 5000 })
  expect(result.error).toBeUndefined()
  expect(result.status, result.stderr).toBe(0)
  const terminal = JSON.parse(result.stdout)
  expect(terminal).toMatchObject({ kind: 'unavailable', code: 'CTL_INTERACTION_INPUT_FAILED' })
  expect(terminal.message).toContain('EIO')
  expect(terminal.message).toContain('read failed')
  expect(terminal.message).toContain('\\u001b')
  expect(terminal.message).not.toContain('\u001b')
})

test('SDK scoped acquisition refusal never falls back or submits, and diagnostics do not leak configuration', async () => {
  const prompt = join(scene.root, 'prompt.txt')
  writeFileSync(prompt, 'secret-sentinel')
  for (const [mode, code, error] of [
    ['invalid', 2, 'NATIVE_CLIENT_INVALID_INPUT'],
    ['failed', 4, 'NATIVE_CONTRIBUTION_START_FAILED'],
  ]) {
    await withInteraction(['--system-prompt-file', prompt, 'hello'], { FIXTURE_SCOPE: mode }, async c => {
      const result = await c.finish()
      expect(result.code, result.stderr).toBe(code)
      expect(result.frames.at(-1).result.code).toBe(error)
      expect(JSON.stringify(result)).not.toContain('secret-sentinel')
      expect(result.frames.some(x => x.type === 'ready')).toBe(false)
    })
  }
  await withInteraction(['--system-prompt-file', prompt, 'hello'], { FIXTURE_SCOPE: 'unknown-on-close' }, async c => {
    await c.called('openSession', () => scene.calls().filter(x => x.method === 'openSession').length === 3)
    c.child.stdin.end()
    const result = await c.finish()
    expect(result.code, result.stderr).toBe(3)
    expect(result.frames.at(-1).result).toMatchObject({ kind: 'unknown', code: 'NATIVE_CONTRIBUTION_UNKNOWN', requestedSessionId: 'one' })
    expect(JSON.stringify(result)).not.toContain('secret-sentinel')
    expect(result.frames.some(x => x.type === 'ready')).toBe(false)
  })
  expect(methods().filter(x => x === 'openSession')).toHaveLength(3)
  expect(methods().filter(x => x === 'close')).toHaveLength(3)
  expect(methods()).not.toContain('prompt')
  expect(methods()).not.toContain('cancel')
})

test('scoped callback and initial prompt use the same acquisition; loss is terminal without replay or cancellation', async () => {
  const prompt = join(scene.root, 'prompt.txt')
  writeFileSync(prompt, 'literal')
  await withInteraction(['--system-prompt-file', prompt, '--questions', 'hello'], { FIXTURE_INTERACT: 'live', FIXTURE_INTERACT_STREAM: 'loss-after-answer' }, async c => {
    const q = await c.frame('delivery')
    await c.frame('prompt-result')
    c.send(answer(q.deliveryId, [select('q', 'Proceed')]))
    const result = await c.finish()
    expect(result.code, result.stderr).toBe(4)
    expect(result.frames.at(-1).result).toMatchObject({ kind: 'stale', code: 'NATIVE_CONTRIBUTION_LOST' })
    expect(result.frames.find(x => x.type === 'prompt-result').result).toMatchObject({ kind: 'accepted', requestId: 'official-request' })
    expect(methods().filter(x => ['openSession', 'prompt', 'session.close', 'close', 'cancel'].includes(x))).toEqual(['openSession', 'prompt', 'session.close', 'close'])
  })
  await withInteraction(['--system-prompt-file', prompt], { FIXTURE_SCOPE: 'cleanup-error' }, async c => {
    await c.frame('ready')
    c.send({ type: 'close' })
    const result = await c.finish()
    expect(result.code).toBe(4)
    expect(result.stderr).toContain('cleanup failed')
    expect(result.stderr).not.toContain('secret-sentinel')
  })
})

test('a removed Session terminates interact with the rejected exit contract', async () => {
  await withInteraction(['--questions'], { FIXTURE_INTERACT_STREAM: 'removed' }, async c => {
    const result = await c.finish()
    expect(result.code, result.stderr).toBe(1)
    expect(result.frames.at(-1)).toMatchObject({ type: 'error', result: { kind: 'rejected', code: 'CTL_SESSION_REMOVED' } })
  })
})
