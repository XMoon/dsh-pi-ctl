import { afterEach, beforeEach, expect, test } from 'vitest'
import { writeFileSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { consumer } from './support/consumer.mjs'

let scene
beforeEach(() => {
  scene = consumer()
  // The executable is the external launcher substitute, not a second parser.
  writeFileSync(join(dirname(scene.anchor), 'bin.js'), `#!/usr/bin/env node
import { readFileSync } from 'node:fs'
if (process.argv[4] === 'acp' && process.argv[5] === 'stdio') process.stdout.write(readFileSync(0))
else console.log(JSON.stringify({ argv: process.argv.slice(2), pid: process.pid, cwd: process.cwd(), home: process.env.DSH_HOME }))
process.exitCode = 7
`, { mode: 0o755 })
  const runtime = JSON.parse(readFileSync(scene.anchor, 'utf8'))
  writeFileSync(scene.anchor, JSON.stringify({ ...runtime, version: '0.2.1-rc.5' }))
})

test('official management commands preserve the Profile and all upstream arguments', () => {
  for (const entry of ['daemon', 'web', 'acp', 'plugin']) {
    const args = ['status', '--unknown', 'a b', '', '--', '--profile', '世界']
    const result = scene.run(['--config', scene.config, entry, ...args])
    const expected = entry === 'plugin'
      ? ['plugin', '--profile', scene.profile, '--', ...args]
      : ['--profile', scene.profile, entry, ...args]
    expect(result.status, result.stderr).toBe(7)
    expect(JSON.parse(result.stdout).argv).toEqual(expected)
    expect(JSON.parse(result.stdout).pid).toBe(result.pid)
  }
  expect(scene.calls()).toEqual([])
})

test('ACP pre-dispatch failure uses stderr and never emits CTL stdout frames', () => {
  const result = scene.run(['--config', join(scene.root, 'missing.toml'), 'acp', 'stdio'])
  expect(result.status).toBe(2)
  expect(result.stdout).toBe('')
  expect(result.stderr).toContain('CTL_CONFIG_READ')
  const invalidJson = scene.run(['--config', scene.config, '--json', 'acp', 'stdio'], {}, 'protocol input')
  expect(invalidJson.status).toBe(2)
  expect(invalidJson.stdout).toBe('')
  expect(invalidJson.stderr).toContain('CTL_INVALID_INPUT')
  expect(invalidJson.stderr).toContain('--json')
  expect(scene.calls()).toEqual([])
})

test('ACP stdio retains input and output without CTL framing', () => {
  const payload = 'hello\0世界\n'
  const result = scene.run(['--config', scene.config, 'acp', 'stdio'], {}, payload)
  expect(result.stdout).toBe(payload)
  expect(result.stderr).toBe('')
  expect(result.status).toBe(7)
  expect(scene.calls()).toEqual([])
})
afterEach(() => scene.close())

test('official TUI launch preserves arguments, process identity and home without Native SDK admission', () => {
  for (const [args, forwarded] of [
    [['tui', '--patch', 'a b.yml', '--patch', '', '--session', '世界', '--', '--json'], ['--patch', 'a b.yml', '--patch', '', '--session', '世界', '--', '--json']],
    [['-c'], ['-c']],
    [['--session=abc'], ['--session=abc']],
    [['--preset', 'standard'], ['--preset', 'standard']],
  ]) {
    const result = scene.run(['--config', scene.config, '--profile=chosen', ...args])
    expect(result.status, result.stdout + result.stderr).toBe(7)
    expect(JSON.parse(result.stdout)).toEqual({ argv: ['--profile', scene.profile, ...forwarded], pid: result.pid, cwd: process.cwd(), home: scene.dshHome })
  }
  expect(scene.calls()).toEqual([])
})

test('implicit launch is refused without a TTY and raw delegation does not pretend to support CTL JSON', () => {
  const prefix = ['--config', scene.config]
  expect(scene.run(prefix).status).toBe(2)
  const json = scene.run([...prefix, '--json', 'tui', '--help'])
  expect(json.status).toBe(2)
  expect(JSON.parse(json.stdout).code).toBe('CTL_INVALID_INPUT')
  expect(scene.run([...prefix, 'unknown-command']).status).toBe(2)
  expect(scene.run([...prefix, '--help'], { PATH: '/nonexistent' }).status).toBe(0)
  expect(scene.calls()).toEqual([])
})
