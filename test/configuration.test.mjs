import { beforeEach, afterEach, expect, test } from 'vitest'
import { consumer } from './support/consumer.mjs'

let scene
beforeEach(() => { scene = consumer() })
afterEach(() => scene.close())
const run = (args, env) => scene.run(['--config', scene.config, '--json', ...args], env)
const body = result => JSON.parse(result.stdout)
const operations = () => scene.calls().filter(row => !['attach', 'close'].includes(row.method))

test('model, preset and permission catalogs are independent official reads', () => {
  for (const [resource, method, value] of [
    ['model', 'modelCatalog', { default: { provider: 'p', model: 'm' } }],
    ['preset', 'listPresets', { presets: [{ id: 'standard' }] }],
    ['permission', 'permissionCatalog', { defaultPreset: 'ask' }],
  ]) {
    const result = run([resource, 'list'])
    expect(result.status, result.stdout + result.stderr).toBe(0)
    expect(body(result)).toMatchObject({ kind: 'ok', value })
    expect(operations().at(-1)).toEqual({ method, args: [] })
  }
  expect(operations()).toHaveLength(3)
})

test('configuration gets preserve the actual separate projections, including null and pending values', () => {
  for (const [resource, value] of [
    ['model', { modelSelection: { lastUsed: { provider: 'p', model: 'old' }, next: { provider: 'p', model: 'next' } }, currentModel: { provider: 'p', model: 'old' } }],
    ['preset', { agentPreset: null }],
    ['permission', { permissions: { currentValue: 'ask' } }],
    ['plan', { plan: { active: false, pending: true } }],
  ]) {
    const result = run([resource, 'get', 'one'])
    expect(result.status, result.stdout + result.stderr).toBe(0)
    expect(body(result)).toEqual({ kind: 'ok', value })
  }
  const missing = run(['model', 'get', 'one'], { FIXTURE_CONFIG: 'missing' })
  expect(missing.status).toBe(4)
  expect(body(missing)).toMatchObject({ kind: 'unavailable', code: 'CTL_CONFIGURATION_UNAVAILABLE' })
  expect(operations()).toEqual(Array(5).fill({ method: 'readConfiguration', args: ['one', true] }))
})

test('policy is a separate passive live-only read, not synthesized from configuration', () => {
  const ready = run(['session', 'policy', 'one'])
  expect(ready.status).toBe(0)
  expect(body(ready)).toMatchObject({ kind: 'ok', value: { approval: { state: 'ready', effective: 'ask' }, sandbox: { state: 'unavailable', reason: 'service-not-installed' } } })
  const cold = run(['session', 'policy', 'one'], { FIXTURE_POLICY: 'cold' })
  expect(cold.status).toBe(4)
  expect(body(cold).kind).toBe('unavailable')
  expect(operations()).toEqual(Array(2).fill({ method: 'readSessionPolicy', args: ['one', true] }))
})

test('configuration sets use exact owned methods, retain commit or queued Plan result, and never synthesize a catalog preflight', () => {
  for (const [args, method, input, value] of [
    [['model', 'set', 'one', 'p', 'm', '--reasoning-effort', 'high'], 'selectModel', [{ provider: 'p', model: 'm', reasoningEffort: 'high' }], { provider: 'p', model: 'm', reasoningEffort: 'high' }],
    [['preset', 'set', 'one', 'standard'], 'selectPreset', ['standard'], 'standard'],
    [['permission', 'set', 'one', 'ask'], 'selectPermissionPreset', ['ask'], { currentValue: 'ask' }],
    [['plan', 'set', 'one', 'on'], 'selectPlanMode', [true], { active: false, pending: true }],
    [['plan', 'set', 'one', 'off'], 'selectPlanMode', [false], { active: true, pending: true }],
  ]) {
    const result = run(args)
    expect(result.status, result.stdout + result.stderr).toBe(0)
    expect(body(result)).toEqual({ kind: 'committed', value })
    expect(operations().slice(-4)).toEqual([{ method: 'listWorkspaces', args: [] }, { method: 'openSession', args: ['one'] }, { method, args: input }, { method: 'session.close', args: [] }])
  }
  const unknown = run(['permission', 'set', 'one', 'ask'], { FIXTURE_PERMISSION: 'unknown' })
  expect(unknown.status).toBe(3)
  expect(body(unknown)).toMatchObject({ kind: 'unknown', commandId: 'official-command' })
  expect(operations()).toHaveLength(24)
  expect(run(['plan', 'set', 'one', 'maybe']).status).toBe(2)
  const syntax = run(['model', 'set', 'one', 'p'])
  expect(syntax.status).toBe(2)
  expect(body(syntax).kind).toBe('error')
  expect(operations()).toHaveLength(24)
})
