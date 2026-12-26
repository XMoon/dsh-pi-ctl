import { beforeEach, afterEach, expect, test } from 'vitest'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import { consumer } from './support/consumer.mjs'

let scene
beforeEach(() => { scene = consumer() })
afterEach(() => scene.close())
const run = (args, env) => scene.run(['--config', scene.config, '--json', 'session', ...args], env)
const body = result => JSON.parse(result.stdout)
const methods = () => scene.calls().map(row => row.method)
const readSessionCalls = () => scene.calls().filter(row => row.method === 'readSession').map(row => row.args)

test('deliverables reads one fixed cut across pages, ignores assistant text, and reports a complete chronological list', () => {
  const result = run(['deliverables', 'one'], { FIXTURE_DELIVERABLES: 'multi' })
  expect(result.status, result.stdout + result.stderr).toBe(0)
  expect(body(result)).toEqual({
    kind: 'ok',
    value: {
      sessionId: 'one',
      cursor: 20,
      throughSeq: 20,
      pagesRead: 2,
      hasMore: false,
      complete: true,
      items: [
        { seq: 5, time: 50, fileIndex: 0, turn: 1, callId: 'present-5', path: '/host/out/notes.txt', description: 'Earlier notes' },
        { seq: 18, time: 180, fileIndex: 0, turn: 3, callId: 'present-18', path: '/host/out/report.md', description: 'Summary report' },
        { seq: 18, time: 180, fileIndex: 1, turn: 3, callId: 'present-18', path: '/host/out/chart.png' },
      ],
    },
  })
  expect(methods()).toEqual(['attach', 'readSession', 'readSession', 'close'])
  expect(methods()).not.toContain('openSession')
  expect(readSessionCalls()).toEqual([
    ['one', {}, true],
    ['one', { throughSeq: 20, beforeSeq: 15 }, true],
  ])
})

test('page limit stops early without claiming completeness', () => {
  const result = run(['deliverables', 'one', '--page-limit', '1'], { FIXTURE_DELIVERABLES: 'multi' })
  expect(result.status, result.stdout + result.stderr).toBe(0)
  expect(body(result)).toEqual({
    kind: 'ok',
    value: {
      sessionId: 'one',
      cursor: 20,
      throughSeq: 20,
      pagesRead: 1,
      hasMore: true,
      complete: false,
      items: [
        { seq: 18, time: 180, fileIndex: 0, turn: 3, callId: 'present-18', path: '/host/out/report.md', description: 'Summary report' },
        { seq: 18, time: 180, fileIndex: 1, turn: 3, callId: 'present-18', path: '/host/out/chart.png' },
      ],
    },
  })
  expect(readSessionCalls()).toEqual([['one', {}, true]])
})

test('explicit history bounds are forwarded and throughSeq stays pinned across pages', () => {
  const result = run(['deliverables', 'one', '--before-seq', '10', '--through-seq', '12', '--max-messages', '20'], { FIXTURE_DELIVERABLES: 'explicit' })
  expect(result.status, result.stdout + result.stderr).toBe(0)
  expect(body(result).value).toEqual({
    sessionId: 'one',
    cursor: 12,
    throughSeq: 12,
    pagesRead: 2,
    hasMore: false,
    complete: true,
    items: [
      { seq: 3, time: 30, fileIndex: 0, turn: 1, callId: 'present-3', path: '/host/out/explicit-old.txt' },
      { seq: 8, time: 80, fileIndex: 0, turn: 2, callId: 'present-8', path: '/host/out/explicit.txt' },
    ],
  })
  expect(readSessionCalls()).toEqual([
    ['one', { beforeSeq: 10, throughSeq: 12, maxMessages: 20 }, true],
    ['one', { throughSeq: 12, beforeSeq: 8, maxMessages: 20 }, true],
  ])
})

test('non-progress guards for empty, seq zero, and non-decreasing pages terminate as incomplete', () => {
  for (const [mode, pagesRead, itemCount] of [['empty-more', 1, 0], ['zero-seq', 1, 0], ['non-progress', 2, 1]]) {
    const start = scene.calls().length
    const result = run(['deliverables', 'one'], { FIXTURE_DELIVERABLES: mode })
    expect(result.status, mode + ': ' + result.stdout + result.stderr).toBe(0)
    expect(body(result).value).toMatchObject({ hasMore: true, complete: false, pagesRead })
    expect(body(result).value.items).toHaveLength(itemCount)
    expect(scene.calls().slice(start).filter(row => row.method === 'readSession')).toHaveLength(pagesRead)
    expect(methods().slice(start)).not.toContain('openSession')
  }
})

test('overlapping boundary records are deduplicated by sequence and file index', () => {
  const result = run(['deliverables', 'one'], { FIXTURE_DELIVERABLES: 'overlap' })
  expect(result.status, result.stdout + result.stderr).toBe(0)
  expect(body(result).value).toMatchObject({ pagesRead: 2, hasMore: false, complete: true })
  expect(body(result).value.items).toEqual([
    { seq: 18, time: 180, fileIndex: 0, turn: 3, callId: 'present-18', path: '/host/out/report.md', description: 'Summary report' },
    { seq: 18, time: 180, fileIndex: 1, turn: 3, callId: 'present-18', path: '/host/out/chart.png' },
  ])
  expect(readSessionCalls()).toEqual([
    ['one', {}, true],
    ['one', { throughSeq: 20, beforeSeq: 18 }, true],
  ])
})

test('malformed canonical events and invalid file entries are ignored without parsing other text', () => {
  const result = run(['deliverables', 'one'], { FIXTURE_DELIVERABLES: 'malformed' })
  expect(result.status, result.stdout + result.stderr).toBe(0)
  expect(body(result).value).toEqual({
    sessionId: 'one',
    cursor: 20,
    throughSeq: 20,
    pagesRead: 1,
    hasMore: false,
    complete: true,
    items: [
      { seq: 7, time: 70, fileIndex: 0, turn: 2, callId: 'present-7', path: '/host/out/keep.txt', description: 'Kept' },
      { seq: 7, time: 70, fileIndex: 6, turn: 2, callId: 'present-7', path: '/host/out/keep-2.txt', description: 'Kept second' },
    ],
  })
})

test('a failed first or later page is returned directly without a partial ok value', () => {
  for (const [mode, kind, code, calls] of [
    ['page1-stale', 'stale', 'NATIVE_GENERATION_STALE', 1],
    ['page2-stale', 'stale', 'NATIVE_GENERATION_STALE', 2],
    ['page2-unavailable', 'unavailable', 'NATIVE_HISTORY_UNAVAILABLE', 2],
  ]) {
    const start = scene.calls().length
    const result = run(['deliverables', 'one'], { FIXTURE_DELIVERABLES: mode })
    expect(result.status, mode + ': ' + result.stdout + result.stderr).toBe(4)
    expect(body(result)).toMatchObject({ kind, code })
    expect(body(result)).not.toHaveProperty('value')
    expect(scene.calls().slice(start).filter(row => row.method === 'readSession')).toHaveLength(calls)
    expect(methods().slice(start)).not.toContain('openSession')
  }
})

test('--parent addresses a direct continuable child like session read and refuses a stale generation', () => {
  const result = run(['deliverables', 'child', '--parent', 'one'], { FIXTURE_CHILD: 'ready', FIXTURE_DELIVERABLES: 'multi' })
  expect(result.status, result.stdout + result.stderr).toBe(0)
  expect(body(result).value).toMatchObject({ sessionId: 'child', pagesRead: 2, complete: true })
  expect(body(result).value.items).toHaveLength(3)
  expect(scene.calls().slice(1)).toEqual([
    { method: 'openSession', args: ['one'] },
    { method: 'observeSubagents', args: ['one'] },
    { method: 'subagents.unsubscribe', args: ['one'] },
    { method: 'readSession', args: ['child', {}, true] },
    { method: 'readSession', args: ['child', { throughSeq: 20, beforeSeq: 15 }, true] },
    { method: 'session.close', args: ['one'] },
    { method: 'close', args: [] },
  ])
  const stale = run(['deliverables', 'child', '--parent', 'one'], { FIXTURE_CHILD: 'ready', FIXTURE_CHILD_LOSS: 'read', FIXTURE_DELIVERABLES: 'multi' })
  expect(stale.status).toBe(4)
  expect(body(stale)).toMatchObject({ kind: 'stale', code: 'NATIVE_GENERATION_STALE' })
  expect(body(stale)).not.toHaveProperty('value')
})

test('invalid deliverables inputs fail with exit 2 before attach', () => {
  for (const args of [
    ['deliverables', ' '],
    ['deliverables', 'one', '--page-limit', '0'],
    ['deliverables', 'one', '--max-messages', '0'],
    ['deliverables', 'one', '--through-seq', '-2'],
    ['deliverables', 'one', '--before-seq', '-1'],
    ['deliverables', 'one', '--parent', 'one'],
    ['deliverables', 'one', '--parent', ' '],
  ]) expect(run(args).status, args.join(' ')).toBe(2)
  expect(scene.calls()).toEqual([])
})

test('SIGINT during a later deliverables page reports cancellation, not partial ok', async () => {
  const child = scene.start(['--config', scene.config, '--json', 'session', 'deliverables', 'one'], { FIXTURE_DELIVERABLES: 'wait-page2' })
  const exited = once(child, 'close')
  let stdout = '', stderr = ''
  child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk })
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk })
  try {
    const deadline = Date.now() + 3000
    while (!methods().includes('deliverables.waiting')) {
      if (child.exitCode !== null || child.signalCode !== null || Date.now() >= deadline) throw Error('Deliverables page not reached: ' + stdout + stderr)
      await delay(10)
    }
    scene.interrupt(child)
    const [code, signal] = await Promise.race([
      exited,
      delay(3000, undefined, { ref: false }).then(() => { throw Error('Deliverables did not settle: ' + stderr) }),
    ])
    expect(code, stdout + stderr).toBe(130)
    expect(signal).toBeNull()
    expect(JSON.parse(stdout)).toMatchObject({ kind: 'unavailable', code: 'NATIVE_READ_CANCELLED' })
    expect(methods()).toEqual(['attach', 'readSession', 'readSession', 'deliverables.waiting', 'deliverables.aborted', 'close'])
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    await exited
  }
}, 8000)
