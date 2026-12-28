import { beforeEach, afterEach, expect, test } from 'vitest'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import { consumer } from './support/consumer.mjs'
import { formatResult } from '../dist/output.js'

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
    const result = run(['queue', ...args], { FIXTURE_QUEUE_STATE: 'text' })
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
  expect(operations().map(row => row.method).slice(1, 6)).toEqual(['listWorkspaces', 'openSession', 'readSessionState', 'updateQueue', 'session.close'])
})

test('queue edit refuses attachment-bearing, nonqueued, absent or unreadable original items without replacing content', () => {
  for (const [mode, exit, code] of [
    ['attachment', 1, 'CTL_QUEUE_ITEM_NOT_TEXT'],
    ['steering', 1, 'CTL_QUEUE_ITEM_NOT_QUEUED'],
    ['missing', 1, 'CTL_QUEUE_ITEM_NOT_QUEUED'],
    ['', 1, 'CTL_QUEUE_ITEM_NOT_QUEUED'],
    ['unavailable', 4, 'NATIVE_SESSION_STATE_UNAVAILABLE'],
  ]) {
    const result = run(['queue', 'edit', 'one', 'inbox-item', 'replacement'], { FIXTURE_QUEUE_STATE: mode })
    expect(result.status, result.stdout + result.stderr).toBe(exit)
    expect(body(result).code).toBe(code)
    expect(operations().slice(-4).map(row => row.method)).toEqual(['listWorkspaces', 'openSession', 'readSessionState', 'session.close'])
  }
  expect(operations().filter(row => row.method === 'updateQueue')).toEqual([])
})

test('queue resume is one archive-gated owned admission and closes its Session handle', () => {
  const resumed = run(['queue', 'resume', 'one'])
  expect(resumed.status, resumed.stdout + resumed.stderr).toBe(0)
  expect(body(resumed)).toEqual({ kind: 'accepted' })
  expect(formatResult(body(resumed), false)).toContain('(acceptance only)')
  expect(operations()).toEqual([
    { method: 'listWorkspaces', args: [] },
    { method: 'openSession', args: ['one'] },
    { method: 'resumeQueue', args: [] },
    { method: 'session.close', args: [] },
  ])
})

test('queue resume preserves rejected and unknown receipts without retry and refuses archived Sessions before open', () => {
  for (const [mode, exit] of [['rejected', 1], ['unknown', 3]]) {
    const start = scene.calls().length
    const result = run(['queue', 'resume', 'one'], { FIXTURE_RESUME_QUEUE: mode })
    expect(result.status, result.stdout + result.stderr).toBe(exit)
    expect(body(result)).toMatchObject({ kind: mode })
    expect(scene.calls().slice(start).map(row => row.method))
      .toEqual(['attach', 'listWorkspaces', 'openSession', 'resumeQueue', 'session.close', 'close'])
  }
  const start = scene.calls().length
  const archived = run(['queue', 'resume', 'one'], { FIXTURE_ARCHIVED_CREATE: 'one' })
  expect(archived.status, archived.stdout + archived.stderr).toBe(1)
  expect(body(archived)).toMatchObject({ kind: 'rejected', code: 'CTL_SESSION_ARCHIVED' })
  expect(scene.calls().slice(start).map(row => row.method)).toEqual(['attach', 'listWorkspaces', 'close'])
})

test('queue resume rejects an empty Session id before attach and gates API 1 or missing SDK methods without retry', () => {
  for (const id of ['', '   ']) {
    const invalid = run(['queue', 'resume', id])
    expect(invalid.status, invalid.stdout + invalid.stderr).toBe(2)
    expect(body(invalid)).toMatchObject({ kind: 'error', code: 'CTL_INVALID_INPUT' })
  }
  expect(scene.calls()).toEqual([])
  const startApi1 = scene.calls().length
  const api1 = run(['queue', 'resume', 'one'], { FIXTURE_API_VERSION: '1' })
  expect(api1.status, api1.stdout + api1.stderr).toBe(4)
  expect(body(api1)).toMatchObject({ kind: 'unsupported', code: 'CTL_SDK_CAPABILITY' })
  expect(scene.calls().slice(startApi1).map(row => row.method)).toEqual(['attach', 'close'])
  const startMissing = scene.calls().length
  const missing = run(['queue', 'resume', 'one'], { FIXTURE_RESUME_QUEUE: 'missing' })
  expect(missing.status, missing.stdout + missing.stderr).toBe(4)
  expect(body(missing)).toMatchObject({ kind: 'unsupported', code: 'CTL_SDK_CAPABILITY' })
  expect(scene.calls().slice(startMissing).map(row => row.method))
    .toEqual(['attach', 'listWorkspaces', 'openSession', 'session.close', 'close'])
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
    expect(scene.interrupt(child)).toBe(true)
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

test('subagent list --running keeps running children and diagnostics across parent availability and failures', () => {
  const full = run(['subagent', 'list', 'one'], { FIXTURE_SUBAGENTS: 'mixed' })
  expect(full.status, full.stdout + full.stderr).toBe(0)
  expect(body(full)).toEqual({ kind: 'ok', value: {
    parentSessionId: 'one', parentAvailable: true,
    descendants: [
      { kind: 'child', id: 'running-child', mode: 'continuable', activity: 'running', hasChildren: false, parentId: 'one', depth: 1 },
      { kind: 'child', id: 'inactive-child', mode: 'continuable', activity: 'inactive', hasChildren: false, parentId: 'one', depth: 1 },
      { kind: 'diagnostic', id: 'diagnostic-child', reason: 'unavailable', parentId: 'one', depth: 1 },
    ],
  } })
  const filtered = run(['subagent', 'list', 'one', '--running'], { FIXTURE_SUBAGENTS: 'mixed' })
  expect(filtered.status, filtered.stdout + filtered.stderr).toBe(0)
  expect(body(filtered)).toEqual({ kind: 'ok', value: {
    parentSessionId: 'one', parentAvailable: true,
    descendants: [
      { kind: 'child', id: 'running-child', mode: 'continuable', activity: 'running', hasChildren: false, parentId: 'one', depth: 1 },
      { kind: 'diagnostic', id: 'diagnostic-child', reason: 'unavailable', parentId: 'one', depth: 1 },
    ],
  } })
  const unavailableParent = run(['subagent', 'list', 'one', '--running'], { FIXTURE_SUBAGENTS: 'parent-unavailable' })
  expect(unavailableParent.status).toBe(0)
  expect(body(unavailableParent).value.parentAvailable).toBe(false)
  expect(body(unavailableParent).value.descendants.map(row => row.id)).toEqual(['running-child', 'diagnostic-child'])
  const failed = run(['subagent', 'list', 'one', '--running'], { FIXTURE_SUBAGENTS: 'stale' })
  expect(failed.status, failed.stdout + failed.stderr).toBe(4)
  expect(body(failed)).toEqual({ kind: 'stale', code: 'NATIVE_GENERATION_STALE', message: 'Lost generation' })
  expect(operations().filter(row => row.method === 'observeSubagents')).toHaveLength(4)
  expect(operations().filter(row => row.method === 'subagents.unsubscribe')).toHaveLength(4)
  expect(operations().filter(row => row.method === 'session.close')).toHaveLength(4)
})

test('subagent follow does not accept --running and keeps its full snapshot stream', () => {
  const rejected = run(['subagent', 'follow', 'one', '--running'])
  expect(rejected.status, rejected.stdout + rejected.stderr).toBe(2)
  expect(body(rejected)).toMatchObject({ kind: 'error', code: 'commander.unknownOption' })
  expect(scene.calls()).toEqual([])
  const follow = run(['subagent', 'follow', 'one'], { FIXTURE_SUBAGENTS: 'follow' })
  expect(follow.status).toBe(4)
  expect(frames(follow)).toMatchObject([
    { type: 'snapshot', value: { descendants: [{ id: 'child', activity: 'running' }] } },
    { type: 'snapshot', value: { descendants: [{ id: 'child', activity: 'inactive' }] } },
    { type: 'error', result: { kind: 'stale' } },
  ])
})
