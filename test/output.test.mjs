import { afterEach, beforeEach, expect, test } from 'vitest'
import { exitFor, formatResult, isWriteReceipt } from '../dist/output.js'
import { consumer } from './support/consumer.mjs'

let scene
beforeEach(() => { scene = consumer() })
afterEach(() => scene.close())

test('redirected one-shot output is compact JSON including acceptance receipts and parser failures', () => {
  for (const [args, expected] of [
    [['session', 'list'], 0],
    [['session', 'send', 'one', 'message'], 0],
    [['session', 'missing-command'], 2],
  ]) {
    const result = scene.run(['--config', scene.config, ...args])
    expect(result.status, result.stderr + result.stdout).toBe(expected)
    expect(result.stdout.trim().split('\n')).toHaveLength(1)
    const body = JSON.parse(result.stdout)
    if (args[1] === 'send') expect(body).toMatchObject({ kind: 'accepted', requestId: 'official-request' })
    if (expected === 2) expect(body.kind).toBe('error')
  }
})

test('human output preserves full IDs, independent results and receipts, without allowing terminal controls', () => {
  const title = '世界\u001b]52;c;bad\u0007\u009b31m'
  const result = { kind: 'unavailable', code: 'gateway/internal', value: {
    metadata: { kind: 'ok', value: { items: [{ sessionId: 'session-full-id', title, running: false, agentAvailable: false }] } },
    content: { kind: 'unavailable', message: 'Index disabled' },
  } }
  const human = formatResult(result, false)
  expect(human).toContain('Session ID: session-full-id')
  expect(human).toContain('世界')
  expect(human).toContain('Running: no')
  expect(human).toContain('Agent available: no')
  expect(human).toContain('Index disabled')
  expect(human).not.toMatch(/[\u001b\u0007\u009b]/)
  expect(JSON.parse(formatResult(result, true))).toEqual(result)
  expect(formatResult({ kind: 'accepted', requestId: 'full-request' }, false)).toContain('acceptance only')
})

test('root help groups human launch and management before automation without DSH', () => {
  const result = scene.run(['--help'], { PATH: '/nonexistent' })
  expect(result.status).toBe(0)
  expect(result.stdout.indexOf('Launch:')).toBeGreaterThan(-1)
  const onboarding = result.stdout.indexOf('For AI agents:')
  expect(onboarding).toBeGreaterThan(-1)
  expect(onboarding).toBeLessThan(result.stdout.indexOf('Launch:'))
  for (const command of ['skills install --agent universal', 'skills update', 'skills show', 'skills show --files']) {
    expect(result.stdout.slice(onboarding, result.stdout.indexOf('Launch:'))).toContain(command)
  }
  expect(result.stdout.indexOf('Management:')).toBeGreaterThan(result.stdout.indexOf('Launch:'))
  expect(result.stdout.indexOf('Session & automation:')).toBeGreaterThan(result.stdout.indexOf('Management:'))
  expect(result.stdout).toContain('upgrade --check')
  expect(scene.calls()).toEqual([])
})

test('Commander errors emit exactly one error result in JSON and non-TTY modes', () => {
  for (const prefix of [['--json'], []]) {
    const result = scene.run(['--config', scene.config, ...prefix, 'session', 'send'])
    expect(result.status, result.stdout + result.stderr).toBe(2)
    expect(result.stderr).toBe('')
    expect(result.stdout.trim().split('\n')).toHaveLength(1)
    expect(JSON.parse(result.stdout)).toMatchObject({ kind: 'error', code: 'commander.missingArgument' })
  }
  expect(scene.calls()).toEqual([])
})

test('live interaction settlements keep their receipt, exit and non-winner meaning', () => {
  const acknowledged = { kind: 'acknowledged-unconfirmed', eventId: 'event-id' }
  const human = formatResult(acknowledged, false)
  expect(human).toContain('Result: acknowledged-unconfirmed (Host acknowledged; not a winner guarantee)')
  expect(human).toContain('event-id')
  expect(exitFor(acknowledged)).toBe(0)
  expect(exitFor({ kind: 'not-observed', code: 'NATIVE_INTERACTION_NOT_OBSERVED', message: 'Not observed' })).toBe(1)
  expect(exitFor({ kind: 'revoked', code: 'NATIVE_INTERACTION_REVOKED', message: 'Revoked' })).toBe(1)
  expect(exitFor({ kind: 'unknown', code: 'gateway/internal', message: 'Reply lost' })).toBe(3)
  expect(isWriteReceipt(acknowledged)).toBe(true)
  expect(isWriteReceipt({ kind: 'not-observed' })).toBe(false)
  expect(isWriteReceipt({ kind: 'revoked' })).toBe(false)
})

test('rename phase receipts with a committed creation are write receipts without widening sessionId', () => {
  expect(isWriteReceipt({ phase: 'rename', creation: { kind: 'committed' } })).toBe(true)
  expect(isWriteReceipt({ kind: 'rejected', phase: 'rename', sessionId: 'created', creation: { kind: 'committed', value: { sessionId: 'created' } } })).toBe(true)
  expect(isWriteReceipt({ phase: 'rename', creation: { kind: 'rejected' } })).toBe(false)
  expect(isWriteReceipt({ sessionId: 'created' })).toBe(false)
  expect(isWriteReceipt({ phase: 'rename' })).toBe(false)
  expect(isWriteReceipt({ phase: 'workspace', creation: { kind: 'committed' } })).toBe(false)
})
