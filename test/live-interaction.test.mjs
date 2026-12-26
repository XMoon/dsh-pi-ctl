import { afterEach, beforeEach, expect, test } from 'vitest'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import { consumer } from './support/consumer.mjs'

let scene
beforeEach(() => { scene = consumer() })
afterEach(() => scene.close())

const base = (...args) => ['--config', scene.config, ...args]
const parse = result => JSON.parse(result.stdout)
const attach = calls => calls.find(row => row.method === 'attach')
const question = {
  scopeId: 'scope', instanceId: 'instance', sessionId: 'one', kind: 'question', eventId: 'event-question', callId: 'call-question',
}
const approval = {
  scopeId: 'scope', instanceId: 'instance', sessionId: 'one', kind: 'approval', eventId: 'event-approval', callId: 'call-approval',
}
const answer = { answers: [{ id: 'q', selected: ['Proceed'], custom: 'keep this literal' }] }
const snapshot = {
  completeness: 'observed-only',
  interactions: [
    {
      ref: { scopeId: 'scope', instanceId: 'instance', sessionId: 'one', kind: 'question', eventId: 'event-question', callId: 'call-question' },
      timed: false,
      questions: [{ id: 'q', question: 'Continue?', detail: 'literal detail', header: 'Question', options: [{ label: 'Proceed' }, { label: 'Cancel' }], multiSelect: false }],
    },
    {
      ref: { scopeId: 'scope', instanceId: 'instance', sessionId: 'one', kind: 'approval', eventId: 'event-approval' },
      toolName: 'bash', reason: 'Needs permission',
    },
  ],
}

function run(args, env = {}) {
  const start = scene.calls().length
  const result = scene.run(base(...args), env)
  return { result, calls: scene.calls().slice(start) }
}

async function waitFor(description, predicate) {
  const deadline = Date.now() + 4000
  for (;;) {
    if (predicate()) return
    if (Date.now() >= deadline) throw Error(description + ': ' + JSON.stringify(scene.calls()))
    await delay(10)
  }
}

test('interaction list attaches live-query without callbacks, opens the exact Session, forwards waitMs and returns the observed-only snapshot', () => {
  const { result, calls } = run(['interaction', 'list', 'one', '--wait-ms', '250'])
  expect(result.status, result.stderr + result.stdout).toBe(0)
  expect(parse(result)).toEqual({ kind: 'ok', value: snapshot })
  expect(attach(calls).args).toEqual([scene.profile, scene.anchor, scene.dshHome, { interactionMode: 'live-query' }])
  expect(calls.some(row => row.method === 'interaction.attach')).toBe(false)
  expect(calls.find(row => row.method === 'openSession').args).toEqual(['one'])
  expect(calls.find(row => row.method === 'readPendingInteractions').args).toEqual(['one', 250, true])
  expect(calls.map(row => row.method)).toEqual(['attach', 'openSession', 'readPendingInteractions', 'session.close', 'close'])
}, 30_000)

test('interaction list omits an unspecified waitMs and rejects a negative one before attach', () => {
  const listed = run(['interaction', 'list', 'one'])
  expect(listed.result.status, listed.result.stderr).toBe(0)
  expect(listed.calls.find(row => row.method === 'readPendingInteractions').args).toEqual(['one', null, true])
  const invalid = run(['interaction', 'list', 'one', '--wait-ms', '-1'])
  expect(invalid.result.status).toBe(2)
  expect(parse(invalid.result)).toMatchObject({ kind: 'error', code: 'CTL_INVALID_INPUT' })
  expect(invalid.calls).toEqual([])
}, 30_000)

test('interaction answer attaches with the reference identity, observes then forwards the exact answer, and maps settlement kinds and exits', () => {
  for (const [mode, expected, status] of [
    ['observed-only', { kind: 'acknowledged-unconfirmed', eventId: question.eventId }, 0],
    ['acknowledged-unconfirmed', { kind: 'acknowledged-unconfirmed', eventId: question.eventId }, 0],
    ['not-observed', { kind: 'not-observed' }, 1],
    ['revoked', { kind: 'revoked' }, 1],
    ['unknown', { kind: 'unknown' }, 3],
    ['rejected', { kind: 'rejected' }, 1],
  ]) {
    const { result, calls } = run(
      ['interaction', 'answer', JSON.stringify(question), JSON.stringify(answer), '--wait-ms', '100'],
      { FIXTURE_LIVE_INTERACTION: mode },
    )
    expect(result.status, `${mode}: ${result.stderr}\n${result.stdout}`).toBe(status)
    expect(parse(result)).toMatchObject(expected)
    expect(attach(calls).args[3]).toEqual({
      interactionMode: 'live-query', expectedScopeId: question.scopeId, expectedInstanceId: question.instanceId,
    })
    expect(calls.find(row => row.method === 'readPendingInteractions').args).toEqual(['one', 100, true])
    const answers = calls.filter(row => row.method === 'answerQuestion')
    expect(answers).toHaveLength(1)
    expect(answers[0].args).toEqual([question, answer, true])
    expect(calls.some(row => row.method === 'respondApproval')).toBe(false)
    expect(calls.map(row => row.method)).toEqual(['attach', 'openSession', 'readPendingInteractions', 'answerQuestion', 'session.close', 'close'])
  }
}, 30_000)

test('interaction answer and approve default their observation wait to 5000 ms', () => {
  const answered = run(['interaction', 'answer', JSON.stringify(question), JSON.stringify(answer)])
  expect(answered.result.status, answered.result.stderr).toBe(0)
  expect(answered.calls.find(row => row.method === 'readPendingInteractions').args).toEqual(['one', 5000, true])
  const approved = run(['interaction', 'approve', JSON.stringify(approval), 'rejected'])
  expect(approved.result.status, approved.result.stderr).toBe(0)
  expect(approved.calls.find(row => row.method === 'readPendingInteractions').args).toEqual(['one', 5000, true])
}, 30_000)

test('interaction answer does not invent an absent callId', () => {
  const { callId: _callId, ...bare } = question
  const { result, calls } = run(['interaction', 'answer', JSON.stringify(bare), JSON.stringify(answer), '--wait-ms', '0'])
  expect(result.status, result.stderr).toBe(0)
  const forwarded = calls.find(row => row.method === 'answerQuestion').args[0]
  expect(forwarded).toEqual(bare)
  expect(Object.hasOwn(forwarded, 'callId')).toBe(false)
}, 30_000)

test('interaction answer leaves not-observed to the SDK after observation instead of fabricating it', () => {
  const missing = { ...question, eventId: 'an-unobserved-event' }
  const { result, calls } = run(
    ['interaction', 'answer', JSON.stringify(missing), JSON.stringify(answer), '--wait-ms', '0'],
    { FIXTURE_LIVE_INTERACTION: 'not-observed' },
  )
  expect(result.status).toBe(1)
  expect(parse(result).kind).toBe('not-observed')
  expect(calls.find(row => row.method === 'readPendingInteractions')).toBeTruthy()
  expect(calls.find(row => row.method === 'answerQuestion').args[0]).toEqual(missing)
}, 30_000)

test('interaction answer returns an observation failure without calling the respond method', () => {
  const { result, calls } = run(
    ['interaction', 'answer', JSON.stringify(question), JSON.stringify(answer), '--wait-ms', '100'],
    { FIXTURE_LIVE_INTERACTION: 'read-stale' },
  )
  expect(result.status).toBe(4)
  expect(parse(result)).toMatchObject({ kind: 'stale', code: 'NATIVE_GENERATION_STALE' })
  expect(calls.map(row => row.method)).toEqual(['attach', 'openSession', 'readPendingInteractions', 'session.close', 'close'])
}, 30_000)

test('interaction approve forwards the exact approval reference and decision with the reference identity and maps settlements', () => {
  for (const decision of ['allowed-once', 'rejected']) {
    for (const [mode, expected, status] of [
      ['observed-only', { kind: 'acknowledged-unconfirmed', eventId: approval.eventId }, 0],
      ['not-observed', { kind: 'not-observed' }, 1],
      ['revoked', { kind: 'revoked' }, 1],
      ['unknown', { kind: 'unknown' }, 3],
      ['rejected', { kind: 'rejected' }, 1],
    ]) {
      const { result, calls } = run(
        ['interaction', 'approve', JSON.stringify(approval), decision, '--wait-ms', '100'],
        { FIXTURE_LIVE_INTERACTION: mode },
      )
      expect(result.status, `${decision}/${mode}: ${result.stderr}\n${result.stdout}`).toBe(status)
      expect(parse(result)).toMatchObject(expected)
      expect(attach(calls).args[3]).toEqual({
        interactionMode: 'live-query', expectedScopeId: approval.scopeId, expectedInstanceId: approval.instanceId,
      })
      expect(calls.find(row => row.method === 'readPendingInteractions').args).toEqual(['one', 100, true])
      const responds = calls.filter(row => row.method === 'respondApproval')
      expect(responds).toHaveLength(1)
      expect(responds[0].args).toEqual([approval, decision, true])
      expect(calls.some(row => row.method === 'answerQuestion')).toBe(false)
      expect(calls.map(row => row.method)).toEqual(['attach', 'openSession', 'readPendingInteractions', 'respondApproval', 'session.close', 'close'])
    }
  }
}, 30_000)

test('interaction validation rejects malformed references, private fields, wrong kinds, decisions and answers before attach', () => {
  const q = JSON.stringify(question)
  const qa = JSON.stringify(answer)
  const a = JSON.stringify(approval)
  const without = (value, field) => { const copy = { ...value }; delete copy[field]; return copy }
  const cases = [
    ['interaction', 'list', '  '],
    ['interaction', 'list', 'one', '--wait-ms', '-1'],
    ['interaction', 'answer', '{', qa],
    ['interaction', 'answer', q, '{'],
    ['interaction', 'answer', '[]', qa],
    ['interaction', 'answer', q, '[]'],
    ['interaction', 'answer', q, qa, '--wait-ms', '-1'],
    ...['scopeId', 'instanceId', 'sessionId', 'kind', 'eventId'].map(field =>
      ['interaction', 'answer', JSON.stringify(without(question, field)), qa]),
    ...['clientId', 'cookie', 'agent'].map(key =>
      ['interaction', 'answer', JSON.stringify({ ...question, [key]: 'secret-sentinel' }), qa]),
    ['interaction', 'answer', JSON.stringify({ ...question, scopeId: ' ' }), qa],
    ['interaction', 'answer', JSON.stringify({ ...question, callId: 5 }), qa],
    ['interaction', 'answer', JSON.stringify({ ...question, kind: 'approval' }), qa],
    ['interaction', 'approve', JSON.stringify({ ...approval, kind: 'question' }), 'allowed-once'],
    ['interaction', 'approve', a, 'always'],
    ['interaction', 'approve', a, 'allowed'],
    ...['no', {}, [], { answers: [{ id: 'q', selected: 'Proceed' }] }, { answers: [{ id: 'q', selected: [1] }] },
      { answers: [{ id: 'q', selected: ['Proceed'], extra: true }] },
      { answers: [{ id: 'q', selected: ['Proceed'], custom: 1 }] },
      { answers: [{ selected: ['Proceed'] }] },
      { answers: [{ id: 1, selected: ['Proceed'] }] },
      { answers: [{ id: 'q', selected: ['Proceed'] }], extra: true }].map(item =>
      ['interaction', 'answer', q, JSON.stringify(item)]),
  ]
  for (const args of cases) {
    const { result, calls } = run(args)
    expect(result.status, `${JSON.stringify(args)}: ${result.stderr}\n${result.stdout}`).toBe(2)
    expect(parse(result)).toMatchObject({ kind: 'error', code: 'CTL_INVALID_INPUT' })
    expect(result.stderr + result.stdout).not.toContain('secret-sentinel')
    expect(calls).toEqual([])
  }
  expect(scene.calls()).toEqual([])
}, 30_000)

test('interaction commands report CTL_SDK_CAPABILITY when live-query handle methods are missing while session interact still uses callbacks', async () => {
  for (const args of [
    ['interaction', 'list', 'one'],
    ['interaction', 'answer', JSON.stringify(question), JSON.stringify(answer)],
    ['interaction', 'approve', JSON.stringify(approval), 'rejected'],
  ]) {
    const { result, calls } = run(args, { FIXTURE_LIVE_INTERACTION: 'missing' })
    expect(result.status, result.stderr + result.stdout).toBe(4)
    expect(parse(result)).toEqual({
      kind: 'unsupported', code: 'CTL_SDK_CAPABILITY', message: 'Installed Native Client does not support live-query interactions',
    })
    expect(attach(calls).args[3]).toMatchObject({ interactionMode: 'live-query' })
    expect(calls.map(row => row.method)).toEqual(['attach', 'openSession', 'session.close', 'close'])
  }
  const child = scene.start(base('session', 'interact', 'one', '--approvals'), { FIXTURE_LIVE_INTERACTION: 'missing', FIXTURE_INTERACT: 'none' })
  const exited = once(child, 'close')
  let stdout = ''
  let stderr = ''
  child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk })
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk })
  child.stdin.on('error', () => {})
  await waitFor('session interact ready', () => stdout.includes('"type":"ready"'))
  child.stdin.write(JSON.stringify({ type: 'close' }) + '\n')
  const [code] = await Promise.race([
    exited,
    delay(4000, undefined, { ref: false }).then(() => { throw Error('session interact did not settle: ' + stdout + stderr) }),
  ])
  expect(code, stderr).toBe(0)
  expect(scene.calls().some(row => row.method === 'interaction.attach' && row.args[1] === true)).toBe(true)
  expect(scene.calls().some(row => row.method === 'readPendingInteractions')).toBe(false)
}, 30_000)

test('interaction answer preserves an acknowledged-unconfirmed receipt on broken stdout without retrying', async () => {
  const child = scene.start(
    base('interaction', 'answer', JSON.stringify(question), JSON.stringify(answer), '--wait-ms', '100'),
    { FIXTURE_LIVE_INTERACTION: 'wait-input' },
  )
  const exited = once(child, 'close')
  let stderr = ''
  child.stdout.on('error', () => {})
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk })
  child.stdin.on('error', () => {})
  await waitFor('answerQuestion wait', () => scene.calls().some(row => row.method === 'answerQuestion'))
  child.stdout.destroy()
  child.stdin.write('release\n')
  const [code] = await Promise.race([
    exited,
    delay(4000, undefined, { ref: false }).then(() => { throw Error('answer did not settle: ' + stderr) }),
  ])
  expect(code).toBe(0)
  expect(stderr).toContain('EPIPE')
  const receipts = stderr.split('\n').filter(line => line.startsWith('{')).map(JSON.parse)
  expect(receipts).toContainEqual({ kind: 'acknowledged-unconfirmed', eventId: question.eventId })
  expect(scene.calls().filter(row => row.method === 'answerQuestion')).toHaveLength(1)
  expect(scene.calls().map(row => row.method)).toContain('session.close')
  expect(scene.calls().map(row => row.method)).toContain('close')
}, 30_000)

test('interaction answer settles unknown on SIGINT with exit 3 and no retry', async () => {
  const child = scene.start(
    base('interaction', 'answer', JSON.stringify(question), JSON.stringify(answer), '--wait-ms', '100'),
    { FIXTURE_LIVE_INTERACTION: 'wait-abort' },
  )
  const exited = once(child, 'close')
  let stdout = ''
  let stderr = ''
  child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk })
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk })
  child.stdin.on('error', () => {})
  await waitFor('answerQuestion wait', () => scene.calls().some(row => row.method === 'answerQuestion'))
  scene.interrupt(child)
  const [code] = await Promise.race([
    exited,
    delay(4000, undefined, { ref: false }).then(() => { throw Error('answer did not settle: ' + stderr) }),
  ])
  expect(code, stderr).toBe(3)
  expect(JSON.parse(stdout.trim().split('\n').at(-1))).toMatchObject({ kind: 'unknown' })
  expect(scene.calls().some(row => row.method === 'liveInteraction.aborted')).toBe(true)
  expect(scene.calls().filter(row => row.method === 'answerQuestion')).toHaveLength(1)
}, 30_000)
