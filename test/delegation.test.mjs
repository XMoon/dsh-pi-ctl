import { afterEach, beforeEach, expect, test } from 'vitest'
import { writeFileSync, readFileSync, mkdirSync } from 'node:fs'
import { dirname, join, delimiter } from 'node:path'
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
    if (process.platform === 'win32') expect(JSON.parse(result.stdout).pid).not.toBe(result.pid)
    else expect(JSON.parse(result.stdout).pid).toBe(result.pid)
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
    const { pid, ...output } = JSON.parse(result.stdout)
    expect(output).toEqual({ argv: ['--profile', scene.profile, ...forwarded], cwd: process.cwd(), home: scene.dshHome })
    if (process.platform === 'win32') expect(pid).not.toBe(result.pid)
    else expect(pid).toBe(result.pid)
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

test.runIf(process.platform === 'win32')('recognized Windows wrappers preserve arguments and reject altered dispatch without falling through', () => {
  const root = dirname(dirname(dirname(dirname(scene.anchor))))
  const launcher = join(root, 'dsh.cmd')
  const target = 'node_modules\\@deepseek-ai\\dsh\\bin.js'
  writeFileSync(launcher, [
    '@ECHO off', 'GOTO start', ':find_dp0', 'SET dp0=%~dp0', 'EXIT /b', ':start', 'SETLOCAL', 'CALL :find_dp0', '',
    'IF EXIST "%dp0%\\node.exe" (', '  SET "_prog=%dp0%\\node.exe"', ') ELSE (', '  SET "_prog=node"',
    '  SET PATHEXT=%PATHEXT:;.JS;=;%', ')', '',
    'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\' + target + '" %*',
    '',
  ].join('\r\n'))
  writeFileSync(scene.config, 'profile = ' + JSON.stringify(scene.profile) + '\ndsh_home = ' + JSON.stringify(scene.dshHome) + '\n')
  const path = [root, dirname(process.execPath)].join(delimiter)
  const args = ['status', 'a b', '', 'literal"quote', 'a&b', '%PATH%', '世界', 'trailing\\']
  const result = scene.run(['--config', scene.config, 'daemon', ...args], { PATH: path, PATHEXT: '.EXE;.CMD' })
  expect(result.status, result.stderr + result.stdout).toBe(7)
  expect(JSON.parse(result.stdout).argv).toEqual(['--profile', scene.profile, 'daemon', ...args])
  const bin = join(root, 'node_modules', '.bin')
  mkdirSync(bin)
  const aube = join(bin, 'dsh.cmd')
  const call = '"%dp0%\\..\\@deepseek-ai\\dsh\\bin.js" %*'
  const wrapper = [
    '@GOTO start', ':find_dp0', '@SET "dp0=%~dp0"', '@EXIT /b', ':start', '@SETLOCAL', '@CALL :find_dp0',
    '@SET NODE_PATH=%dp0%..;%dp0%..\\.mise\\node_modules', '@IF EXIST "%dp0%\\node.exe" (',
    '  "%dp0%\\node.exe" ' + call, ') ELSE (', '  @SET PATHEXT=%PATHEXT:;.JS;=;%', '  node ' + call, ')',
  ].join('\r\n')
  writeFileSync(aube, wrapper)
  const aubePath = [bin, path].join(delimiter)
  const native = scene.run(['--config', scene.config, '--json', 'host', 'status'], { PATH: aubePath, PATHEXT: '.EXE;.CMD', FIXTURE_ATTACH_ERROR: 'NATIVE_CLIENT_UNSUPPORTED_DSH' })
  expect(native.status, native.stderr + native.stdout).toBe(4)
  expect(JSON.parse(native.stdout).code).toBe('NATIVE_CLIENT_UNSUPPORTED_DSH')
  const delegated = scene.run(['--config', scene.config, 'daemon', ...args], { PATH: aubePath, PATHEXT: '.EXE;.CMD' })
  expect(delegated.status, delegated.stderr + delegated.stdout).toBe(7)
  expect(JSON.parse(delegated.stdout).argv).toEqual(['--profile', scene.profile, 'daemon', ...args])
  writeFileSync(aube, wrapper + '\r\n@echo unexpected extra command')
  const altered = scene.run(['--config', scene.config, 'daemon', ...args], { PATH: aubePath, PATHEXT: '.EXE;.CMD' })
  expect(altered.status).toBe(4)
  expect(altered.stderr).toContain('dsh_anchor')
  expect(altered.stdout).toBe('')
  writeFileSync(join(bin, 'other.js'), 'process.exit(99)')
  writeFileSync(aube, wrapper.replaceAll('..\\@deepseek-ai\\dsh\\bin.js', 'other.js'))
  const mismatched = scene.run(['--config', scene.config, 'daemon', ...args], { PATH: aubePath, PATHEXT: '.EXE;.CMD' })
  expect(mismatched.status).toBe(4)
  expect(mismatched.stderr).toContain('target does not match its package')
  expect(mismatched.stdout).toBe('')
  const unknown = join(scene.root, 'unknown')
  mkdirSync(unknown)
  writeFileSync(join(unknown, 'dsh.cmd'), '@echo never execute this\r\n')
  const rejected = scene.run(['--config', scene.config, 'daemon', ...args], { PATH: [unknown, path].join(delimiter), PATHEXT: '.EXE;.CMD' })
  expect(rejected.status).toBe(4)
  expect(rejected.stdout).toBe('')
  expect(scene.calls()).toEqual([{ method: 'attach', args: [scene.profile, scene.anchor, scene.dshHome] }])
})
