import { beforeEach, afterEach, expect, test } from 'vitest'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import { consumer } from './support/consumer.mjs'
import { formatResult } from '../dist/output.js'

let scene
beforeEach(() => { scene = consumer() })
afterEach(() => scene.close())
const run = (args, env) => scene.run(['--config', scene.config, '--json', ...args], env)
const runWithInput = (args, input, env) => scene.run(['--config', scene.config, '--json', ...args], env, input)
const body = result => JSON.parse(result.stdout)
const operations = () => scene.calls().filter(row => !['attach', 'close'].includes(row.method))
const noSession = () => expect(scene.calls().filter(row => ['openSession', 'listSessions'].includes(row.method))).toEqual([])

async function epipeReceipt(args, env, method) {
  const start = scene.calls().length
  const child = scene.start(['--config', scene.config, '--json', ...args], env)
  const exited = once(child, 'close')
  let stderr = ''
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk })
  try {
    const deadline = Date.now() + 3000
    while (!scene.calls().slice(start).some(row => row.method === method)) {
      if (child.exitCode !== null || child.signalCode !== null || Date.now() >= deadline) throw Error(method + ' not reached: ' + stderr)
      await delay(10)
    }
    child.stdout.destroy()
    child.stdin.end('release')
    const [code, signal] = await Promise.race([exited, delay(3000, undefined, { ref: false }).then(() => { throw Error(method + ' not settled: ' + stderr) })])
    return { code, signal, stderr, methods: scene.calls().slice(start).map(row => row.method) }
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    await exited
  }
}

test('schedule reads forward exact inputs with AbortSignal and distinguish failures from empty results', () => {
  const limits = run(['schedule', 'limits'])
  expect(limits.status, limits.stdout + limits.stderr).toBe(0)
  expect(body(limits)).toEqual({ kind: 'ok', value: { newSessionIntervalSeconds: 60 } })
  const catalog = run(['schedule', 'catalog'])
  expect(catalog.status, catalog.stdout + catalog.stderr).toBe(0)
  expect(body(catalog)).toMatchObject({ kind: 'ok', value: [{ id: 'sched' }] })
  const list = run(['schedule', 'list'])
  expect(list.status, list.stdout + list.stderr).toBe(0)
  expect(body(list)).toMatchObject({ kind: 'ok', value: { items: [{ id: 'sched' }], shown: 1, total: 1, limit: 50, offset: 0 } })
  const active = run(['schedule', 'list', '--active', '--limit', '3', '--offset', '4'])
  expect(active.status, active.stdout + active.stderr).toBe(0)
  const inactive = run(['schedule', 'list', '--inactive'])
  expect(inactive.status, inactive.stdout + inactive.stderr).toBe(0)
  const read = run(['schedule', 'read', 'sched-1'])
  expect(read.status, read.stdout + read.stderr).toBe(0)
  expect(body(read)).toMatchObject({ kind: 'ok', value: { id: 'sched-1' } })
  const defaultHistory = run(['schedule', 'history', 'sched-1'])
  expect(defaultHistory.status, defaultHistory.stdout + defaultHistory.stderr).toBe(0)
  expect(body(defaultHistory)).toMatchObject({ kind: 'ok', value: { id: 'sched-1', retention: { days: 30, records: 100 } } })
  const explicitHistory = run(['schedule', 'history', 'sched-1', '--limit', '5', '--before', 'cursor-1'])
  expect(explicitHistory.status, explicitHistory.stdout + explicitHistory.stderr).toBe(0)
  expect(operations()).toEqual([
    { method: 'readScheduleDeliveryLimits', args: [true] },
    { method: 'scheduleCatalog', args: [true] },
    { method: 'listSchedules', args: [{}, true] },
    { method: 'listSchedules', args: [{ active: true, limit: 3, offset: 4 }, true] },
    { method: 'listSchedules', args: [{ active: false }, true] },
    { method: 'readSchedule', args: ['sched-1', true] },
    { method: 'readScheduleHistory', args: ['sched-1', { limit: 20 }, true] },
    { method: 'readScheduleHistory', args: ['sched-1', { limit: 5, before: 'cursor-1' }, true] },
  ])
  noSession()

  const emptyCatalog = run(['schedule', 'catalog'], { FIXTURE_SCHEDULE: 'empty' })
  expect(emptyCatalog.status, emptyCatalog.stdout + emptyCatalog.stderr).toBe(0)
  expect(body(emptyCatalog)).toEqual({ kind: 'ok', value: [] })
  const emptyList = run(['schedule', 'list'], { FIXTURE_SCHEDULE: 'empty' })
  expect(emptyList.status, emptyList.stdout + emptyList.stderr).toBe(0)
  expect(body(emptyList)).toMatchObject({ kind: 'ok', value: { items: [], shown: 0, total: 0 } })

  for (const [mode, kind, code] of [
    ['unavailable', 'unavailable', 'NATIVE_SCHEDULE_UNAVAILABLE'],
    ['unsupported', 'unsupported', 'NATIVE_SCHEDULE_UNSUPPORTED'],
    ['stale', 'stale', 'NATIVE_GENERATION_STALE'],
    ['closed', 'closed', 'NATIVE_CLIENT_CLOSED'],
  ]) {
    for (const args of [['limits'], ['catalog'], ['list'], ['read', 'sched-1'], ['history', 'sched-1']]) {
      const result = run(['schedule', ...args], { FIXTURE_SCHEDULE: mode })
      expect(result.status, result.stdout + result.stderr).toBe(4)
      expect(body(result)).toMatchObject({ kind, code })
    }
  }
  noSession()
}, 30_000)

test('schedule create validates and forwards every timing and target variant, including stdin prompts', async () => {
  const timings = [
    { kind: 'after', after_seconds: 60 },
    { kind: 'at', at: '2026-12-31T00:00:00.000Z' },
    { kind: 'at', at: { date: '2026-12-31', time: '09:00', time_zone: 'UTC' } },
    { kind: 'every', every_seconds: 120 },
    { kind: 'daily', daily: { time: '09:00', time_zone: 'UTC' } },
    { kind: 'weekly', weekly: { time: '09:00', time_zone: 'UTC', weekdays: [1, 3, 5] } },
    { kind: 'cron', cron: { expression: '0 9 * * *', time_zone: 'UTC' } },
    { kind: 'rrule', rrule: 'FREQ=DAILY;BYHOUR=9' },
  ]
  const base = ['schedule', 'create', '--title', 'Nightly', '--prompt', 'Summarize.']
  for (const timing of timings) {
    const result = run([...base, '--timing', JSON.stringify(timing)])
    expect(result.status, result.stdout + result.stderr).toBe(0)
    expect(body(result)).toMatchObject({ kind: 'committed', value: { id: 'created' } })
    expect(operations().at(-1)).toEqual({
      method: 'createSchedule', args: [{ title: 'Nightly', prompt: 'Summarize.', timing }, true],
    })
  }
  const targets = [
    { kind: 'session', sessionId: 'one' },
    { kind: 'new_once' },
    { kind: 'new_once', create: {} },
    { kind: 'new_once', create: { cwd: '/host/project' } },
    { kind: 'new_once', create: { workspaceId: 'ws-1', agentPreset: 'standard' } },
    { kind: 'new', create: { cwd: '/host/project', agentPreset: 'standard' } },
    { kind: 'new', create: { workspaceId: 'ws-1', agentPreset: 'standard' } },
    { kind: 'new' },
  ]
  for (const target of targets) {
    const result = run([...base, '--timing', JSON.stringify(timings[0]), '--target', JSON.stringify(target)])
    expect(result.status, result.stdout + result.stderr).toBe(0)
    expect(operations().at(-1)).toEqual({
      method: 'createSchedule', args: [{ title: 'Nightly', prompt: 'Summarize.', timing: timings[0], target }, true],
    })
  }
  const piped = runWithInput(['schedule', 'create', '--title', 'Pipe', '--stdin', '--timing', JSON.stringify(timings[0])], 'line one\nline two\n')
  expect(piped.status, piped.stdout + piped.stderr).toBe(0)
  expect(operations().at(-1)).toEqual({
    method: 'createSchedule', args: [{ title: 'Pipe', prompt: 'line one\nline two\n', timing: timings[0] }, true],
  })
  for (const [mode, exit, expected] of [
    ['rejected', 1, { kind: 'rejected', code: 'schedule/target-archived' }],
    ['unknown', 3, { kind: 'unknown', code: 'gateway/internal' }],
    ['unavailable', 4, { kind: 'unavailable', code: 'NATIVE_SCHEDULE_UNAVAILABLE' }],
    ['unsupported', 4, { kind: 'unsupported', code: 'NATIVE_SCHEDULE_UNSUPPORTED' }],
    ['stale', 4, { kind: 'stale', code: 'NATIVE_GENERATION_STALE' }],
    ['closed', 4, { kind: 'closed', code: 'NATIVE_CLIENT_CLOSED' }],
    ['not-dispatched', 1, { kind: 'not-dispatched', code: 'NATIVE_CLIENT_CLOSED' }],
  ]) {
    const start = scene.calls().length
    const result = run([...base, '--timing', JSON.stringify(timings[0])], { FIXTURE_SCHEDULE: mode })
    expect(result.status, result.stdout + result.stderr).toBe(exit)
    expect(body(result)).toMatchObject(expected)
    expect(scene.calls().slice(start).map(row => row.method)).toEqual(['attach', 'createSchedule', 'close'])
  }
  for (const [extra, exit] of [
    [{ FIXTURE_SCHEDULE: 'wait-input' }, 0],
    [{ FIXTURE_SCHEDULE: 'wait-input', FIXTURE_SCHEDULE_RESULT: 'unknown' }, 3],
  ]) {
    const result = await epipeReceipt([...base, '--timing', JSON.stringify(timings[0])], extra, 'createSchedule')
    expect(result.code, result.stderr).toBe(exit)
    expect(result.signal).toBeNull()
    expect(result.stderr).toContain('EPIPE')
    const receiptLine = result.stderr.split('\n').filter(line => line.startsWith('{')).map(JSON.parse)
      .find(item => item.kind === (exit === 0 ? 'committed' : 'unknown'))
    expect(receiptLine).toMatchObject(exit === 0 ? { kind: 'committed', value: { id: 'created' } } : { kind: 'unknown', code: 'gateway/internal' })
    expect(result.methods).toEqual(['attach', 'createSchedule', 'close'])
  }
  noSession()
}, 30_000)

test('schedule edit forwards partial patches, explicit CAS tokens and preserves conflicts and unknown without retry', () => {
  const timing = { kind: 'after', after_seconds: 60 }
  const target = { kind: 'session', sessionId: 'one' }
  const base = ['schedule', 'edit', 'sched-1']
  for (const [opts, payload] of [
    [['--title', 'New title'], { patch: { title: 'New title' } }],
    [['--prompt', 'New prompt'], { patch: { prompt: 'New prompt' } }],
    [['--timing', JSON.stringify(timing)], { patch: { timing } }],
    [['--target', JSON.stringify(target)], { patch: { target } }],
    [['--target', JSON.stringify({ kind: 'new_once', create: { workspaceId: 'ws-1', agentPreset: 'standard' } })], {
      patch: { target: { kind: 'new_once', create: { workspaceId: 'ws-1', agentPreset: 'standard' } } },
    }],
    [['--target', JSON.stringify({ kind: 'new', create: { workspaceId: 'ws-1', agentPreset: 'standard' } })], {
      patch: { target: { kind: 'new', create: { workspaceId: 'ws-1', agentPreset: 'standard' } } },
    }],
    [['--active', 'true'], { patch: { active: true } }],
    [['--active', 'false'], { patch: { active: false } }],
    [['--title', 'New title', '--active', 'false'], { patch: { title: 'New title', active: false } }],
    [['--title', 'New title', '--expected-updated-at', '2026-12-26T00:00:00.000Z'], {
      patch: { title: 'New title' }, expectedUpdatedAt: '2026-12-26T00:00:00.000Z',
    }],
    [['--title', 'New title', '--expected-updated-at', 'null'], { patch: { title: 'New title' }, expectedUpdatedAt: null }],
  ]) {
    const result = run([...base, ...opts])
    expect(result.status, result.stdout + result.stderr).toBe(0)
    expect(body(result)).toMatchObject({ kind: 'committed', value: { id: 'sched-1' } })
    expect(operations().at(-1)).toEqual({ method: 'editSchedule', args: ['sched-1', payload, true] })
  }
  const piped = runWithInput([...base, '--stdin'], 'new line one\nnew line two\n')
  expect(piped.status, piped.stdout + piped.stderr).toBe(0)
  expect(operations().at(-1)).toEqual({
    method: 'editSchedule', args: ['sched-1', { patch: { prompt: 'new line one\nnew line two\n' } }, true],
  })
  for (const [mode, exit, expected] of [
    ['conflict', 1, { kind: 'rejected', code: 'schedule_conflict' }],
    ['not-found', 1, { kind: 'rejected', code: 'schedule_not_found' }],
    ['unknown', 3, { kind: 'unknown', code: 'gateway/internal' }],
    ['unavailable', 4, { kind: 'unavailable', code: 'NATIVE_SCHEDULE_UNAVAILABLE' }],
  ]) {
    const start = scene.calls().length
    const result = run([...base, '--title', 'New title', '--expected-updated-at', '2026-12-26T00:00:00.000Z'], { FIXTURE_SCHEDULE: mode })
    expect(result.status, result.stdout + result.stderr).toBe(exit)
    expect(body(result)).toMatchObject(expected)
    expect(scene.calls().slice(start).map(row => row.method)).toEqual(['attach', 'editSchedule', 'close'])
  }
  noSession()
}, 30_000)

test('schedule run preserves exact admission receipts, refusals, unknown and SIGINT precedence', async () => {
  const accepted = run(['schedule', 'run', 'sched-1'])
  expect(accepted.status, accepted.stdout + accepted.stderr).toBe(0)
  expect(body(accepted)).toMatchObject({ kind: 'accepted', value: { id: 'sched-1' } })
  expect(formatResult(body(accepted), false)).toContain('acceptance only')
  expect(operations().at(-1)).toEqual({ method: 'runSchedule', args: ['sched-1', true] })
  for (const [mode, exit, expected] of [
    ['pending', 1, { kind: 'rejected', code: 'schedule_execution_pending' }],
    ['not-found', 1, { kind: 'rejected', code: 'schedule_not_found' }],
    ['unknown', 3, { kind: 'unknown', code: 'gateway/internal' }],
    ['unavailable', 4, { kind: 'unavailable', code: 'NATIVE_SCHEDULE_UNAVAILABLE' }],
    ['unsupported', 4, { kind: 'unsupported', code: 'NATIVE_SCHEDULE_UNSUPPORTED' }],
    ['stale', 4, { kind: 'stale', code: 'NATIVE_GENERATION_STALE' }],
    ['closed', 4, { kind: 'closed', code: 'NATIVE_CLIENT_CLOSED' }],
    ['not-dispatched', 1, { kind: 'not-dispatched', code: 'NATIVE_CLIENT_CLOSED' }],
  ]) {
    const start = scene.calls().length
    const result = run(['schedule', 'run', 'sched-1'], { FIXTURE_SCHEDULE: mode })
    expect(result.status, result.stdout + result.stderr).toBe(exit)
    expect(body(result)).toMatchObject(expected)
    expect(scene.calls().slice(start).map(row => row.method)).toEqual(['attach', 'runSchedule', 'close'])
  }
  noSession()

  for (const [extra, exit] of [
    [{ FIXTURE_SCHEDULE: 'wait-input' }, 0],
    [{ FIXTURE_SCHEDULE: 'wait-input', FIXTURE_SCHEDULE_RESULT: 'unknown' }, 3],
  ]) {
    const result = await epipeReceipt(['schedule', 'run', 'sched-1'], extra, 'runSchedule')
    expect(result.code, result.stderr).toBe(exit)
    expect(result.signal).toBeNull()
    expect(result.stderr).toContain('EPIPE')
    const receiptLine = result.stderr.split('\n').filter(line => line.startsWith('{')).map(JSON.parse)
      .find(item => item.kind === (exit === 0 ? 'accepted' : 'unknown'))
    expect(receiptLine).toMatchObject(exit === 0 ? { kind: 'accepted', value: { id: 'sched-1' } } : { kind: 'unknown', code: 'gateway/internal' })
    expect(result.methods).toEqual(['attach', 'runSchedule', 'close'])
  }

  const start = scene.calls().length
  const child = scene.start(['--config', scene.config, '--json', 'schedule', 'run', 'sched-1'], { FIXTURE_SCHEDULE: 'wait-abort' })
  const exited = once(child, 'close')
  let stdout = '', stderr = ''
  child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk })
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk })
  try {
    const deadline = Date.now() + 3000
    while (!scene.calls().slice(start).some(row => row.method === 'runSchedule')) {
      if (child.exitCode !== null || child.signalCode !== null || Date.now() >= deadline) throw Error('run not reached: ' + stderr)
      await delay(10)
    }
    scene.interrupt(child)
    const [code, signal] = await Promise.race([exited, delay(3000, undefined, { ref: false }).then(() => { throw Error('run not settled: ' + stderr) })])
    expect(code, stdout + stderr).toBe(3)
    expect(signal).toBeNull()
    expect(JSON.parse(stdout)).toMatchObject({ kind: 'unknown' })
    expect(scene.calls().slice(start).map(row => row.method)).toEqual(['attach', 'runSchedule', 'schedule.aborted', 'close'])
    expect(scene.calls().slice(start)[1].args).toEqual(['sched-1', true])
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    await exited
  }
}, 30_000)

test('schedule invalid CLI input fails with exit 2 before attach', () => {
  const timing = JSON.stringify({ kind: 'after', after_seconds: 60 })
  for (const args of [
    ['schedule', 'list', '--limit', '0'],
    ['schedule', 'list', '--limit', 'abc'],
    ['schedule', 'list', '--offset', '-1'],
    ['schedule', 'history', 'sched-1', '--limit', '0'],
    ['schedule', 'history', 'sched-1', '--limit', '101'],
    ['schedule', 'history', 'sched-1', '--before', '  '],
    ['schedule', 'read', '  '],
    ['schedule', 'create', '--title', 'T', '--prompt', 'P', '--timing', 'not json'],
    ['schedule', 'create', '--title', 'T', '--prompt', 'P', '--timing', '{}'],
    ['schedule', 'create', '--title', 'T', '--prompt', 'P', '--timing', JSON.stringify({ kind: 'after', after_seconds: 60, extra: true })],
    ['schedule', 'create', '--title', 'T', '--prompt', 'P', '--timing', JSON.stringify({ kind: 'after', after_seconds: 0 })],
    ['schedule', 'create', '--title', 'T', '--prompt', 'P', '--timing', JSON.stringify({ kind: 'weekly', weekly: { time: '09:00', time_zone: 'UTC', weekdays: [0] } })],
    ['schedule', 'create', '--title', 'T', '--prompt', 'P', '--timing', timing, '--target', 'not json'],
    ['schedule', 'create', '--title', 'T', '--prompt', 'P', '--timing', timing, '--target', JSON.stringify({ kind: 'new', create: { cwd: 'relative/path' } })],
    ['schedule', 'create', '--title', 'T', '--prompt', 'P', '--timing', timing, '--target', JSON.stringify({ kind: 'new_once', create: { workspaceId: 'ws-1', cwd: '/host/project' } })],
    ['schedule', 'create', '--title', 'T', '--prompt', 'P', '--timing', timing, '--target', JSON.stringify({ kind: 'new', create: { workspaceId: '   ' } })],
    ['schedule', 'create', '--title', 'T', '--prompt', 'P', '--timing', timing, '--target', JSON.stringify({ kind: 'nope' })],
    ['schedule', 'create', '--title', 'T', '--prompt', 'P', '--timing', timing, '--target', JSON.stringify({ kind: 'session', sessionId: '' })],
    ['schedule', 'create', '--title', ' ', '--prompt', 'P', '--timing', timing],
    ['schedule', 'create', '--title', 'T', '--timing', timing],
    ['schedule', 'edit', 'sched-1'],
    ['schedule', 'edit', 'sched-1', '--expected-updated-at', 'token'],
    ['schedule', 'edit', 'sched-1', '--active', 'yes'],
    ['schedule', 'edit', 'sched-1', '--title', ' '],
    ['schedule', 'edit', 'sched-1', '--target', JSON.stringify({ kind: 'new', create: { workspaceId: 'ws-1', cwd: '/host/project' } })],
    ['schedule', 'edit', 'sched-1', '--target', JSON.stringify({ kind: 'new_once', create: { workspaceId: '' } })],
    ['schedule', 'edit', 'sched-1', '--expected-updated-at', '   ', '--title', 'T'],
  ]) {
    const result = run(args)
    expect(result.status, args.join(' ') + '\n' + result.stdout + result.stderr).toBe(2)
    expect(body(result), args.join(' ')).toMatchObject({ kind: 'error', code: 'CTL_INVALID_INPUT' })
  }
  for (const args of [
    ['schedule', 'list', '--active', '--inactive'],
    ['schedule', 'create', '--title', 'T', '--prompt', 'P', '--stdin', '--timing', timing],
    ['schedule', 'edit', 'sched-1', '--prompt', 'P', '--stdin'],
  ]) {
    const result = run(args)
    expect(result.status, args.join(' ') + '\n' + result.stdout + result.stderr).toBe(2)
  }
  expect(scene.calls()).toEqual([])
}, 30_000)

test('schedule target workspaceId and cwd are mutually exclusive and workspaceId must be nonempty', () => {
  const timing = JSON.stringify({ kind: 'after', after_seconds: 60 })
  for (const args of [
    ['schedule', 'create', '--title', 'T', '--prompt', 'P', '--timing', timing, '--target', JSON.stringify({ kind: 'new_once', create: { workspaceId: 'ws-1', cwd: '/host/project' } })],
    ['schedule', 'edit', 'sched-1', '--target', JSON.stringify({ kind: 'new', create: { workspaceId: 'ws-1', cwd: '/host/project' } })],
  ]) {
    const result = run(args)
    expect(result.status, result.stdout + result.stderr).toBe(2)
    expect(body(result)).toMatchObject({
      kind: 'error', code: 'CTL_INVALID_INPUT',
      message: 'target.create.workspaceId and target.create.cwd are mutually exclusive',
    })
  }
  for (const args of [
    ['schedule', 'create', '--title', 'T', '--prompt', 'P', '--timing', timing, '--target', JSON.stringify({ kind: 'new', create: { workspaceId: '' } })],
    ['schedule', 'edit', 'sched-1', '--target', JSON.stringify({ kind: 'new_once', create: { workspaceId: '   ' } })],
  ]) {
    const result = run(args)
    expect(result.status, result.stdout + result.stderr).toBe(2)
    expect(body(result)).toMatchObject({
      kind: 'error', code: 'CTL_INVALID_INPUT',
      message: 'target.create.workspaceId must be a non-empty string',
    })
  }
  expect(scene.calls()).toEqual([])
})

test('API 1 refuses schedule target.create.workspaceId before createSchedule and editSchedule', () => {
  const timing = JSON.stringify({ kind: 'after', after_seconds: 60 })
  for (const args of [
    ['schedule', 'create', '--title', 'T', '--prompt', 'P', '--timing', timing, '--target', JSON.stringify({ kind: 'new_once', create: { workspaceId: 'ws-1', agentPreset: 'standard' } })],
    ['schedule', 'edit', 'sched-1', '--target', JSON.stringify({ kind: 'new', create: { workspaceId: 'ws-1', agentPreset: 'standard' } })],
  ]) {
    const result = run(args, { FIXTURE_API_VERSION: '1' })
    expect(result.status, result.stdout + result.stderr).toBe(4)
    expect(body(result)).toEqual({
      kind: 'unsupported',
      code: 'CTL_SDK_CAPABILITY',
      message: 'Installed Native Client API 1 does not support schedule target.create.workspaceId; Native API 2 is required.',
    })
  }
  expect(operations()).toEqual([])
})

test('missing Schedule SDK methods return CTL_SDK_CAPABILITY for all eight subcommands', () => {
  const timing = JSON.stringify({ kind: 'after', after_seconds: 60 })
  for (const [args, method] of [
    [['schedule', 'limits'], 'readScheduleDeliveryLimits'],
    [['schedule', 'catalog'], 'scheduleCatalog'],
    [['schedule', 'list'], 'listSchedules'],
    [['schedule', 'read', 'sched-1'], 'readSchedule'],
    [['schedule', 'history', 'sched-1'], 'readScheduleHistory'],
    [['schedule', 'create', '--title', 'T', '--prompt', 'P', '--timing', timing], 'createSchedule'],
    [['schedule', 'edit', 'sched-1', '--title', 'T'], 'editSchedule'],
    [['schedule', 'run', 'sched-1'], 'runSchedule'],
  ]) {
    const result = run(args, { FIXTURE_SCHEDULE: 'missing' })
    expect(result.status, result.stdout + result.stderr).toBe(4)
    expect(body(result)).toEqual({
      kind: 'unsupported', code: 'CTL_SDK_CAPABILITY', message: `Installed Native Client does not support ${method}`,
    })
  }
  expect(operations()).toEqual([])
}, 30_000)
