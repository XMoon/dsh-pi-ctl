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
const operations = () => scene.calls().filter(row => !['attach', 'close'].includes(row.method))

test('mcp list returns the complete detached manager roster and preserves unavailable results', () => {
  const listed = run(['mcp', 'list'])
  expect(listed.status, listed.stdout + listed.stderr).toBe(0)
  expect(body(listed)).toEqual({ kind: 'ok', value: [
    { name: 'local-tools', configured: true, status: { state: 'connected', toolCount: 2, connectedAt: 10 } },
    { name: 'plugin-tools', configured: true, status: { state: 'waiting-authorization', reason: 'missing', lastError: 'Authorization required' } },
    { name: 'removed-tools', configured: false, status: { state: 'failed', reason: 'cleanup', result: { closeConfirmed: false, cleanupError: 'child did not exit' } } },
  ] })
  expect(operations()).toEqual([{ method: 'listMcpServers', args: [true] }])
  expect(scene.calls().filter(row => row.method === 'openSession')).toEqual([])

  const unavailable = run(['mcp', 'list'], { FIXTURE_MCP: 'unavailable' })
  expect(unavailable.status, unavailable.stdout + unavailable.stderr).toBe(4)
  expect(body(unavailable)).toMatchObject({ kind: 'unavailable', code: 'NATIVE_MCP_UNAVAILABLE' })
  expect(operations().at(-1)).toEqual({ method: 'listMcpServers', args: [true] })
  expect(scene.calls().filter(row => row.method === 'openSession')).toEqual([])

  const stale = run(['mcp', 'list'], { FIXTURE_MCP: 'list-stale' })
  expect(stale.status, stale.stdout + stale.stderr).toBe(4)
  expect(body(stale)).toMatchObject({ kind: 'stale', code: 'NATIVE_GENERATION_STALE' })
  expect(operations().at(-1)).toEqual({ method: 'listMcpServers', args: [true] })
})

test('mcp probe forwards the literal name and AbortSignal without a roster pre-read and preserves every outcome', () => {
  const name = '  literal\tname  '
  const success = run(['mcp', 'probe', name])
  expect(success.status, success.stdout + success.stderr).toBe(0)
  expect(body(success)).toEqual({ kind: 'ok', value: {
    ok: true, serverInfo: { name: 'Fixture Server', version: '1.2.3' }, toolNames: ['alpha', 'beta'],
    truncated: true, durationMs: 7, closeConfirmed: true,
  } })
  const failed = run(['mcp', 'probe', name], { FIXTURE_MCP: 'probe-fail' })
  expect(failed.status, failed.stdout + failed.stderr).toBe(0)
  expect(body(failed)).toEqual({ kind: 'ok', value: {
    ok: false, stage: 'list', message: 'tools/list failed', durationMs: 12,
    closeConfirmed: false, cleanupError: 'probe connection did not close',
  } })
  const rejected = run(['mcp', 'probe', name], { FIXTURE_MCP: 'probe-rejected' })
  expect(rejected.status, rejected.stdout + rejected.stderr).toBe(1)
  expect(body(rejected)).toMatchObject({ kind: 'rejected', code: 'NATIVE_MCP_PROBE_REFUSED' })
  const unavailable = run(['mcp', 'probe', name], { FIXTURE_MCP: 'unavailable' })
  expect(unavailable.status, unavailable.stdout + unavailable.stderr).toBe(4)
  expect(body(unavailable)).toMatchObject({ kind: 'unavailable', code: 'NATIVE_MCP_UNAVAILABLE' })
  expect(operations()).toEqual(Array(4).fill({ method: 'probeMcpServer', args: [name, true] }))
  expect(scene.calls().filter(row => ['listMcpServers', 'openSession', 'listSessions'].includes(row.method))).toEqual([])
})

test('mcp restart preserves one-shot admission receipts without retry or roster pre-read', () => {
  const name = '  literal name  '
  for (const [mode, exit, expected] of [
    [undefined, 0, { kind: 'accepted' }],
    ['restart-rejected', 1, { kind: 'rejected', code: 'NATIVE_MCP_RESTART_REFUSED' }],
    ['restart-unknown', 3, { kind: 'unknown', code: 'gateway/internal' }],
    ['unavailable', 4, { kind: 'unavailable', code: 'NATIVE_MCP_UNAVAILABLE' }],
  ]) {
    const result = run(['mcp', 'restart', name], mode === undefined ? {} : { FIXTURE_MCP: mode })
    expect(result.status, result.stdout + result.stderr).toBe(exit)
    expect(body(result)).toMatchObject(expected)
    if (exit === 0) expect(formatResult(body(result), false)).toContain('acceptance only')
  }
  expect(operations()).toEqual(Array(4).fill({ method: 'restartMcpServer', args: [name, true] }))
  expect(scene.calls().filter(row => ['listMcpServers', 'openSession', 'listSessions'].includes(row.method))).toEqual([])
})

test('mcp probe and restart reject an empty name before any attach', () => {
  for (const args of [['mcp', 'probe', ' '], ['mcp', 'restart', '\t']]) {
    const result = run(args)
    expect(result.status, result.stdout + result.stderr).toBe(2)
    expect(body(result)).toMatchObject({ kind: 'error', code: 'CTL_INVALID_INPUT', message: 'MCP server name must not be empty' })
  }
  expect(scene.calls()).toEqual([])
})

test('missing MCP SDK methods return CTL_SDK_CAPABILITY for every subcommand', () => {
  for (const [mode, args, method] of [
    ['missing-list', ['mcp', 'list'], 'listMcpServers'],
    ['missing-probe', ['mcp', 'probe', 'local-tools'], 'probeMcpServer'],
    ['missing-restart', ['mcp', 'restart', 'local-tools'], 'restartMcpServer'],
    ['missing', ['mcp', 'list'], 'listMcpServers'],
    ['missing', ['mcp', 'probe', 'local-tools'], 'probeMcpServer'],
    ['missing', ['mcp', 'restart', 'local-tools'], 'restartMcpServer'],
  ]) {
    const result = run(args, { FIXTURE_MCP: mode })
    expect(result.status, result.stdout + result.stderr).toBe(4)
    expect(body(result)).toEqual({
      kind: 'unsupported', code: 'CTL_SDK_CAPABILITY', message: `Installed Native Client does not support ${method}`,
    })
  }
  expect(operations()).toEqual([])
})

test('stdout EPIPE after mcp restart preserves the complete accepted or unknown receipt', async () => {
  for (const [env, exit, receipt] of [
    [{ FIXTURE_MCP: 'wait-input' }, 0, { kind: 'accepted' }],
    [{ FIXTURE_MCP: 'wait-input', FIXTURE_MCP_RESULT: 'unknown' }, 3, { kind: 'unknown', code: 'gateway/internal', message: 'Reply lost' }],
  ]) {
    const start = scene.calls().length
    const child = scene.start(['--config', scene.config, '--json', 'mcp', 'restart', 'one'], env)
    const exited = once(child, 'close')
    let stderr = ''
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk })
    try {
      const deadline = Date.now() + 3000
      while (!scene.calls().slice(start).some(row => row.method === 'restartMcpServer')) {
        if (child.exitCode !== null || child.signalCode !== null || Date.now() >= deadline) throw Error('restart not reached: ' + stderr)
        await delay(10)
      }
      child.stdout.destroy()
      child.stdin.end('release')
      const [code, signal] = await Promise.race([exited, delay(3000, undefined, { ref: false }).then(() => { throw Error('restart not settled: ' + stderr) })])
      expect(code, stderr).toBe(exit)
      expect(signal).toBeNull()
      expect(stderr).toContain('EPIPE')
      expect(stderr.split('\n').filter(line => line.startsWith('{')).map(JSON.parse)).toContainEqual(receipt)
      expect(scene.calls().slice(start).map(row => row.method)).toEqual(['attach', 'restartMcpServer', 'close'])
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
      await exited
    }
  }
}, 8000)

test('SIGINT during mcp restart propagates the AbortSignal and preserves unknown over the signal exit', async () => {
  const start = scene.calls().length
  const child = scene.start(['--config', scene.config, '--json', 'mcp', 'restart', 'one'], { FIXTURE_MCP: 'wait-abort' })
  const exited = once(child, 'close')
  let stdout = '', stderr = ''
  child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk })
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk })
  try {
    const deadline = Date.now() + 3000
    while (!scene.calls().slice(start).some(row => row.method === 'restartMcpServer')) {
      if (child.exitCode !== null || child.signalCode !== null || Date.now() >= deadline) throw Error('restart not reached: ' + stderr)
      await delay(10)
    }
    scene.interrupt(child)
    const [code, signal] = await Promise.race([exited, delay(3000, undefined, { ref: false }).then(() => { throw Error('restart not settled: ' + stderr) })])
    expect(code, stdout + stderr).toBe(3)
    expect(signal).toBeNull()
    expect(JSON.parse(stdout)).toMatchObject({ kind: 'unknown' })
    expect(scene.calls().slice(start).map(row => row.method)).toEqual(['attach', 'restartMcpServer', 'mcp.aborted', 'close'])
    expect(scene.calls().slice(start)[1].args).toEqual(['one', true])
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    await exited
  }
}, 8000)
