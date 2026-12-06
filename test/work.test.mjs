import { beforeEach, afterEach, expect, test } from 'vitest'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import { consumer } from './support/consumer.mjs'

let scene
beforeEach(() => { scene = consumer() })
afterEach(() => scene.close())
const run = (args, env) => scene.run(['--config', scene.config, '--json', ...args], env)
const body = result => JSON.parse(result.stdout)
const frames = result => result.stdout.trim().split('\n').map(JSON.parse)
const operations = () => scene.calls().filter(row => !['attach', 'close'].includes(row.method))

test('queue list preserves null on cold Sessions and edits use actual inbox item ids and action shapes', () => {
  const list = run(['queue', 'list', 'one'])
  expect(list.status).toBe(0)
  expect(body(list)).toMatchObject({ kind: 'ok', value: { active: false, queue: null } })
  for (const [args, action] of [
    [['edit', 'one', 'inbox-item', '  exact text  '], { kind: 'edit', content: [{ type: 'text', text: '  exact text  ' }] }],
    [['remove', 'one', 'inbox-item'], { kind: 'remove' }],
    [['steer', 'one', 'inbox-item'], { kind: 'steer' }],
  ]) {
    const result = run(['queue', ...args])
    expect(result.status, result.stdout + result.stderr).toBe(0)
    expect(body(result)).toEqual({ kind: 'accepted' })
    expect(operations().at(-2)).toEqual({ method: 'updateQueue', args: ['inbox-item', action] })
    expect(operations().at(-1).method).toBe('session.close')
  }
  const unknown = run(['queue', 'remove', 'one', 'inbox-item'], { FIXTURE_QUEUE: 'unknown' })
  expect(unknown.status).toBe(3)
  expect(body(unknown).kind).toBe('unknown')
  expect(operations().filter(row => row.method === 'updateQueue')).toHaveLength(4)
  expect(operations()[0]).toEqual({ method: 'readSessionState', args: ['one'] })
})

test('Job list reads one whole-set snapshot and releases the root subscription even on a synchronous stale result', () => {
  const roster = run(['job', 'list', 'one'])
  expect(roster.status, roster.stdout + roster.stderr).toBe(0)
  expect(body(roster)).toMatchObject({ kind: 'ok', value: [{ id: 'job', status: 'running' }] })
  const stale = run(['job', 'list', 'one'], { FIXTURE_JOBS: 'stale' })
  expect(stale.status).toBe(4)
  expect(body(stale).kind).toBe('stale')
  expect(operations()).toEqual(Array(2).fill([{ method: 'observeJobs', args: ['one'] }, { method: 'jobs.unsubscribe', args: [] }]).flat())
})

test('Job follow preserves absolute offsets, gaps, and terminal status; logs stops at the opening high-water mark', () => {
  for (const [verb, types] of [['follow', ['opened', 'output', 'status', 'end']], ['logs', ['opened', 'output', 'end']]]) {
    const result = run(['job', verb, 'one', 'job', '--from', '2'])
    expect(result.status, result.stdout + result.stderr).toBe(0)
    const emitted = frames(result)
    expect(emitted.map(row => row.type)).toEqual(types)
    expect(emitted[0]).toMatchObject({ from: 2, job: { id: 'job', output: { earliest: 4, total: 8 } } })
    expect(emitted[1]).toMatchObject({ next: 8, lossy: true, chunks: [{ at: 4, gapBefore: true, text: 'test' }] })
  }
  expect(operations()).toEqual(Array(2).fill([{ method: 'followJob', args: ['one', 'job', 2, true] }, { method: 'job.return', args: [] }]).flat())
  const empty = run(['job', 'logs', 'one', 'job', '--from', '8'])
  expect(empty.status).toBe(0)
  expect(frames(empty).map(row => row.type)).toEqual(['opened', 'end'])
})

test('Job follow reports real failure without replay; Job stop is one admission, not proof of termination', () => {
  const failed = run(['job', 'follow', 'one', 'job'], { FIXTURE_JOB_FOLLOW: 'stale' })
  expect(failed.status).toBe(4)
  expect(frames(failed).at(-1)).toMatchObject({ type: 'error', result: { kind: 'stale' } })
  const stopped = run(['job', 'stop', 'one', 'job'])
  expect(stopped.status).toBe(0)
  expect(body(stopped)).toEqual({ kind: 'accepted', value: { outcome: 'requested' } })
  expect(operations()).toEqual([{ method: 'followJob', args: ['one', 'job', null, true] }, { method: 'job.return', args: [] }, { method: 'stopJob', args: ['one', 'job'] }])
})

test('SIGINT while Job follow awaits output aborts and releases observation without stopping the Job', async () => {
  const child = scene.start(['--config', scene.config, '--json', 'job', 'follow', 'one', 'job'], { FIXTURE_JOB_FOLLOW: 'wait-abort' })
  const exited = once(child, 'close')
  let stdout = '', stderr = ''
  child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk })
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk })
  try {
    const deadline = Date.now() + 3000
    while (!scene.calls().some(row => row.method === 'job.waiting')) {
      if (child.exitCode !== null || child.signalCode !== null || Date.now() >= deadline) {
        throw Error('Job follow did not reach pending output: ' + stdout + stderr)
      }
      await delay(10)
    }
    expect(child.exitCode).toBeNull()
    expect(child.signalCode).toBeNull()
    expect(child.kill('SIGINT')).toBe(true)
    const [code, signal] = await Promise.race([exited, delay(3000, undefined, { ref: false }).then(() => { throw Error('Job follow did not settle after SIGINT') })])
    expect(code, stdout + stderr).toBe(130)
    expect(signal).toBeNull()
    const emitted = frames({ stdout })
    expect(emitted.map(row => row.type)).toEqual(['opened', 'output', 'error'])
    expect(emitted[0]).toMatchObject({ job: { id: 'job', status: 'running' } })
    expect(emitted.at(-1)).toMatchObject({ result: { kind: 'unavailable', code: 'NATIVE_READ_CANCELLED' } })
    expect(scene.calls().map(row => row.method)).toEqual(['attach', 'followJob', 'job.waiting', 'job.aborted', 'job.return', 'close'])
    expect(operations()).toContainEqual({ method: 'job.aborted', args: [true] })
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    await exited
  }
}, 8000)

test('subagent list and follow retain whole official descendant snapshots and release only their owned observation', () => {
  const list = run(['subagent', 'list', 'one'])
  expect(list.status).toBe(0)
  expect(body(list)).toMatchObject({ kind: 'ok', value: { parentSessionId: 'one', descendants: [{ id: 'child', activity: 'running' }] } })
  const follow = run(['subagent', 'follow', 'one'], { FIXTURE_SUBAGENTS: 'follow' })
  expect(follow.status).toBe(4)
  expect(frames(follow)).toMatchObject([
    { type: 'snapshot', value: { descendants: [{ id: 'child', activity: 'running' }] } },
    { type: 'snapshot', value: { descendants: [{ id: 'child', activity: 'inactive' }] } },
    { type: 'error', result: { kind: 'stale' } },
  ])
  expect(operations().map(row => row.method)).toEqual(Array(2).fill(['openSession', 'observeSubagents', 'subagents.unsubscribe', 'session.close']).flat())
})
