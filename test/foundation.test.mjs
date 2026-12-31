import { afterEach, beforeEach, expect, test } from 'vitest'
import { mkdirSync, writeFileSync, renameSync, symlinkSync, readFileSync, statSync, existsSync, cpSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { consumer } from './support/consumer.mjs'
import { selectProfile } from '../dist/profiles.js'

let scene
beforeEach(() => { scene = consumer() })
afterEach(() => scene.close())

test('help and version do not load a missing configuration or runtime', () => {
  for (const option of ['--help', '--version']) {
    const result = scene.run(['--config', join(scene.root, 'missing.toml'), option], { PATH: '/nonexistent' })
    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout).not.toBe('')
  }
  expect(scene.calls()).toEqual([])
})

test('completion emits local shell source without configuration or runtime', () => {
  const file = join(scene.root, 'missing.toml')
  const run = args => scene.run(['--config', file, ...args], { PATH: '/nonexistent' })
  for (const [shell, registration] of [['bash', 'complete -F'], ['zsh', 'compdef'], ['fish', 'complete -c']]) {
    const result = run(['completion', shell])
    expect(result.status, result.stderr).toBe(0)
    expect(result.stderr).toBe('')
    expect(result.stdout).toContain(registration)
    expect(result.stdout).toMatch(/\n$/)
    expect(result.stdout).not.toMatch(/^\s*\{/)
  }
  const invalid = run(['completion', 'powershell'])
  expect(invalid.status).toBe(2)
  expect(invalid.stderr).toBe('')
  expect(invalid.stdout).toContain('powershell')
  const json = run(['--json', 'completion', 'bash'])
  expect(json.status).toBe(2)
  expect(JSON.parse(json.stdout).code).toBe('CTL_INVALID_INPUT')
  const help = run(['--help'])
  expect(help.status).toBe(0)
  expect(help.stdout).toContain('completion')
  expect(help.stdout).not.toContain('__complete')
  expect(existsSync(file)).toBe(false)
  expect(scene.calls()).toEqual([])
})

test('completion follows registered commands and options without crossing delegation or consuming values as commands', () => {
  const file = join(scene.root, 'missing.toml')
  const query = (shell, prefix, ...words) => {
    const result = scene.run(['--config', file, '__complete', '--', shell, prefix, ...words], { PATH: '/nonexistent' })
    expect(result.status, result.stderr).toBe(0)
    expect(result.stderr).toBe('')
    return result.stdout.split('\n').filter(Boolean)
  }
  for (const [prefix, words, candidate] of [
    ['se', [], 'session'], ['--pro', [], '--profile'], ['--cont', [], '--continue'],
    ['se', ['--profile', 'chosen', 'session'], 'send'],
    ['sen', ['--profile=chosen', 'session'], 'send'],
    ['sen', ['--profile', '=', 'chosen', 'session'], 'send'],
    ['sen', ['--config', 'a b', 'session'], 'send'],
    ['se', ['subagent', 'models'], 'set'],
    ['del', ['session'], 'deliverables'],
    ['--page', ['session', 'deliverables', 'id'], '--page-limit'],
    ['wa', ['session'], 'wait-any'],
    ['--com', ['session', 'read', 'one'], '--compact'],
    ['--com', ['session', 'wait', 'one'], '--compact'],
    ['--pa', ['workspace', 'list'], '--path'],
    ['--no-s', ['workspace', 'list'], '--no-sessions'],
    ['--no-', ['workspace', 'list', '--path', '/host/project'], '--no-sessions'],
    ['--no-f', [], '--no-fast'],
    ['se', ['--no-fast'], 'session'],
    ['--tit', ['session', 'create'], '--title'],
    ['--run', ['subagent', 'list', 'one'], '--running'],
    ['--no-', ['session', 'wait', 'one'], '--no-output'],
    ['--com', ['session', 'wait-any', 'one'], '--compact'],
    ['--no-', ['session', 'wait-any', 'one'], '--no-output'],
    ['--ag', ['skills', 'install'], '--agent'],
    ['sh', ['skills', '--agent', 'session'], 'show'],
    ['--att', ['session', 'send', 'id'], '--attachment'],
    ['--att', ['session', 'send', 'id', '--attachment', '{"path":"a b"}'], '--attachment'],
    ['--ho', ['file', 'read', 'id', 'path'], '--host-id'],
    ['--ho', ['file', 'list', 'id', 'path'], '--host-id'],
    ['fo', ['session'], 'fork'],
    ['--at', ['session', 'fork', 'id'], '--at-seq'],
    ['li', ['file'], 'list'],
    ['mc', [], 'mcp'],
    ['l', ['mcp'], 'list'],
    ['p', ['mcp'], 'probe'],
    ['r', ['mcp'], 'restart'],
    ['sc', [], 'schedule'],
    ['li', ['schedule'], 'limits'],
    ['hi', ['schedule'], 'history'],
    ['cr', ['schedule'], 'create'],
    ['in', [], 'interaction'],
    ['li', ['interaction'], 'list'],
    ['an', ['interaction'], 'answer'],
    ['ap', ['interaction'], 'approve'],
    ['--wai', ['interaction', 'list', 'one'], '--wait-ms'],
    ['re', ['queue'], 'resume'],
    ['en', ['workspace'], 'env'],
    ['up', ['workspace', 'env'], 'update'],
    ['ch', ['workspace', 'env'], 'check'],
    ['--arc', ['session', 'search', 'q'], '--archived'],
    ['--exp', ['session', 'search', 'q'], '--expanded'],
    ['--see', ['session', 'search', 'q'], '--seen'],
    ['--conti', ['session', 'search', 'q'], '--continuation'],
  ]) expect(query('bash', prefix, ...words), JSON.stringify(words)).toContain(candidate)
  for (const words of [
    ['--profile'], ['--profile', '='], ['session', 'send', 'id', '--attachment'],
    ['session', '--'], ['session', 'unknown'], ['--unknown'], ['help'], ['--version'],
    ['tui'], ['daemon'], ['web'], ['acp'], ['plugin'], ['-c'], ['--continue'], ['--session=abc'], ['--preset'],
  ]) expect(query('bash', '--pro', ...words), JSON.stringify(words)).toEqual([])
  for (const shell of ['bash', 'zsh', 'fish']) {
    expect(query(shell, 'f', 'completion')).toEqual(['fish'])
    expect(query(shell, 'sen', '--profile=chosen', 'session')).toContain('send')
  }
  expect(query('bash', '')).not.toContain('__complete')
  expect(query('bash', '--fa')).toEqual([])
  expect(query('bash', '--run', 'subagent', 'follow', 'one')).toEqual([])
  expect(query('bash', '', 'schedule')).toEqual(expect.arrayContaining(['catalog', 'create', 'edit', 'history', 'limits', 'list', 'read', 'run']))
  expect(query('bash', '', 'schedule')).not.toContain('delete')
  expect(query('bash', '', 'schedule')).not.toContain('watch')
  expect(existsSync(file)).toBe(false)
  expect(scene.calls()).toEqual([])
}, 60_000)

test('local config manages an explicit file without DSH, preserves other fields and reports effective overrides', () => {
  const file = join(scene.root, 'fresh', 'config.toml')
  const run = (args, env = {}) => scene.run(['--config', file, '--json', 'config', ...args], { PATH: '/nonexistent', ...env })
  expect(JSON.parse(run(['path']).stdout).value).toBe(file)
  expect(existsSync(file)).toBe(false)
  expect(run(['set', 'profile', 'chosen']).status).toBe(0)
  const changedHome = run(['set', 'dsh_home', scene.dshHome])
  expect(changedHome.status).toBe(0)
  expect(JSON.parse(changedHome.stdout).value).toMatchObject({ key: 'dsh_home', stored: scene.dshHome })
  expect(changedHome.stderr).toMatch(/Profile.*new DSH home/)
  expect(run(['set', 'dsh_home', scene.dshHome]).stderr).toBe('')
  if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600)
  expect(JSON.parse(run(['get', 'profile'], { DSH_PI_CTL_PROFILE: 'temporary' }).stdout).value).toEqual({ value: 'temporary', source: 'environment' })
  expect(JSON.parse(run(['get', 'profile']).stdout).value).toEqual({ value: 'chosen', source: 'file' })
  expect(JSON.parse(run(['get', 'dsh_home']).stdout).value.value).toBe(scene.dshHome)
  const removedHome = run(['unset', 'dsh_home'])
  expect(removedHome.status).toBe(0)
  expect(removedHome.stderr).toMatch(/Profile.*new DSH home/)
  expect(JSON.parse(run(['get', 'profile']).stdout).value.value).toBe('chosen')
  expect(JSON.parse(run(['get', 'dsh_home']).stdout).value.value).toBeNull()
  expect(run(['unset', 'dsh_home']).stderr).toBe('')
  expect(run(['unset', 'profile']).status).toBe(0)
  expect(JSON.parse(run(['get', 'profile']).stdout).value.value).toBeNull()
  expect(run(['set', 'dsh_home', scene.dshHome]).stderr).toBe('')
  expect(run(['set', 'profile', '../bad']).status).toBe(2)
  expect(run(['set', 'unknown', 'value']).status).toBe(2)
  writeFileSync(file, 'profile = [')
  expect(run(['set', 'profile', 'chosen']).status).toBe(2)
  expect(readFileSync(file, 'utf8')).toBe('profile = [')
  expect(scene.calls()).toEqual([])
})

test('--fast and --no-fast=1 are rejected with exit 2 before dispatch', () => {
  for (const args of [
    ['--fast', 'tui'],
    ['--no-fast=1'],
    ['--fast'],
  ]) {
    const result = scene.run(['--config', join(scene.root, 'missing.toml'), ...args], { PATH: '/nonexistent' })
    expect(result.status, JSON.stringify(args)).toBe(2)
    expect(result.stdout + result.stderr).not.toBe('')
    expect(JSON.parse(result.stdout)).toMatchObject({ kind: 'error' })
  }
  expect(scene.calls()).toEqual([])
})

test('Profile discovery selects only declared enabled owned installations, without SDK attach or machine guesses', () => {
  const old = join(scene.dshHome, 'profiles', 'old')
  cpSync(scene.profileDir, old, { recursive: true })
  const oldPackage = join(old, 'node_modules', '@xmoon76', 'dsh-pi-tui', 'package.json')
  writeFileSync(oldPackage, JSON.stringify({ name: '@xmoon76/dsh-pi-tui', version: '0.5.7', exports: { '.': './index.mjs' } }))
  const disabled = join(scene.dshHome, 'profiles', 'disabled')
  cpSync(old, disabled, { recursive: true })
  writeFileSync(join(disabled, 'package.json'), JSON.stringify({ dependencies: { '@xmoon76/dsh-pi-tui': '0.5.7' } }))
  const file = join(scene.root, 'unselected.toml')
  const config = `dsh_home=${JSON.stringify(scene.dshHome)}\ndsh_anchor=${JSON.stringify(scene.anchor)}\n`
  writeFileSync(file, config)
  const run = args => scene.run(['--config', file, '--json', ...args])
  const list = run(['config', 'profiles'])
  expect(list.status, list.stdout + list.stderr).toBe(0)
  expect(JSON.parse(list.stdout).value.items).toMatchObject([
    { name: 'chosen', selectable: true, nativeExport: true },
    { name: 'disabled', selectable: false },
    { name: 'old', selectable: true, nativeExport: false, version: '0.5.7' },
  ])
  const missing = run(['session', 'list'])
  expect(missing.status).toBe(2)
  expect(JSON.parse(missing.stdout).message).toContain('"old"')
  expect(run(['config', 'select']).status).toBe(2)
  expect(readFileSync(file, 'utf8')).toBe(config)
  const single = scene.run(['--config', file, '--json', '--dsh-home', join(scene.root, 'absent'), 'config', 'profiles'])
  expect(JSON.parse(single.stdout).value.items).toEqual([])
  expect(scene.calls()).toEqual([])
})

test('Profile discovery surfaces unexpected optional-export resolution errors', () => {
  const broken = join(scene.dshHome, 'profiles', 'broken')
  cpSync(scene.profileDir, broken, { recursive: true })
  const manifest = join(broken, 'node_modules', '@xmoon76', 'dsh-pi-tui', 'package.json')
  writeFileSync(manifest, JSON.stringify({
    name: '@xmoon76/dsh-pi-tui', version: '1.0.0',
    exports: { './package.json': './package.json', './native-client': '../outside.mjs' },
  }))
  const file = join(scene.root, 'broken-profile.toml')
  writeFileSync(file, `dsh_home=${JSON.stringify(scene.dshHome)}\ndsh_anchor=${JSON.stringify(scene.anchor)}\n`)
  const result = scene.run(['--config', file, '--json', 'config', 'profiles'])
  expect(result.status, result.stdout + result.stderr).toBe(0)
  const item = JSON.parse(result.stdout).value.items.find(item => item.name === 'broken')
  expect(item).toMatchObject({ selectable: false })
  expect(item.reason).toContain('ERR_INVALID_PACKAGE_TARGET')
  expect(scene.calls()).toEqual([])
})

test('the selected TOML profile owns the SDK and doctor closes the authenticated client', () => {
  const manifest = join(scene.sdkDir, 'package.json')
  writeFileSync(manifest, JSON.stringify({ ...JSON.parse(readFileSync(manifest, 'utf8')), version: '0.6.0' }))
  for (const [search, fork, fileList, mcp, schedule, features] of [
    ['enabled', 'enabled', 'enabled', 'present', 'present', { 'session.search.content': 'sdk-present', 'session.fork': 'sdk-present', 'file.list': 'sdk-present', 'mcp.manager': 'sdk-present', schedule: 'sdk-present' }],
    ['missing', 'missing', 'missing', 'missing', 'missing', { 'session.search.content': 'sdk-missing', 'session.fork': 'sdk-missing', 'file.list': 'sdk-missing', 'mcp.manager': 'sdk-missing', schedule: 'sdk-missing' }],
    ['enabled', 'missing', 'enabled', 'present', 'present', { 'session.search.content': 'sdk-present', 'session.fork': 'sdk-missing', 'file.list': 'sdk-present', 'mcp.manager': 'sdk-present', schedule: 'sdk-present' }],
    ['enabled', 'enabled', 'missing', 'present', 'present', { 'session.search.content': 'sdk-present', 'session.fork': 'sdk-present', 'file.list': 'sdk-missing', 'mcp.manager': 'sdk-present', schedule: 'sdk-present' }],
    ['enabled', 'enabled', 'enabled', 'missing', 'present', { 'session.search.content': 'sdk-present', 'session.fork': 'sdk-present', 'file.list': 'sdk-present', 'mcp.manager': 'sdk-missing', schedule: 'sdk-present' }],
    ['enabled', 'enabled', 'enabled', 'present', 'missing', { 'session.search.content': 'sdk-present', 'session.fork': 'sdk-present', 'file.list': 'sdk-present', 'mcp.manager': 'sdk-present', schedule: 'sdk-missing' }],
  ]) {
    const start = scene.calls().length
    const result = scene.run(['--config', scene.config, 'doctor', '--json'], { FIXTURE_SEARCH: search, FIXTURE_FORK: fork, FIXTURE_FILE_LIST: fileList, FIXTURE_MCP: mcp, FIXTURE_SCHEDULE: schedule })
    expect(result.status, result.stderr + result.stdout).toBe(0)
    expect(JSON.parse(result.stdout)).toMatchObject({ kind: 'ok', value: {
      profile: scene.profile, dshHome: scene.dshHome, dshAnchor: scene.anchor, sdkVersion: '0.6.0', apiVersion: 2,
      host: { identity: { hostPid: 123 } },
      nativeCapabilities: { baseline: 'admitted', features },
    } })
    expect(scene.calls().slice(start)).toEqual([{ method: 'attach', args: [scene.profile, scene.anchor, scene.dshHome] }, { method: 'close', args: [] }])
  }
})

test('doctor reports mcp.manager present only when all three MCP root methods exist', () => {
  for (const mode of ['missing-list', 'missing-probe', 'missing-restart']) {
    const result = scene.run(['--config', scene.config, '--json', 'doctor'], { FIXTURE_MCP: mode })
    expect(result.status, result.stdout + result.stderr).toBe(0)
    expect(JSON.parse(result.stdout)).toMatchObject({
      kind: 'ok', value: { nativeCapabilities: { baseline: 'admitted', features: { 'mcp.manager': 'sdk-missing' } } },
    })
  }
})

test('doctor reports schedule present only when all eight Schedule root methods exist', () => {
  for (const method of ['readScheduleDeliveryLimits', 'scheduleCatalog', 'listSchedules', 'readSchedule',
    'readScheduleHistory', 'createSchedule', 'editSchedule', 'runSchedule']) {
    const result = scene.run(['--config', scene.config, '--json', 'doctor'], { FIXTURE_SCHEDULE: 'missing-' + method })
    expect(result.status, result.stdout + result.stderr).toBe(0)
    expect(JSON.parse(result.stdout)).toMatchObject({
      kind: 'ok', value: { nativeCapabilities: { baseline: 'admitted', features: { schedule: 'sdk-missing' } } },
    })
  }
})

test('doctor reports workspace.environment only on API 2 when both environment root methods exist', () => {
  const feature = env => {
    const result = scene.run(['--config', scene.config, '--json', 'doctor'], env)
    expect(result.status, result.stdout + result.stderr).toBe(0)
    return JSON.parse(result.stdout).value.nativeCapabilities.features['workspace.environment']
  }
  expect(feature({})).toBe('sdk-present')
  for (const env of [
    { FIXTURE_WORKSPACE_ENV_METHODS: 'missing-update' },
    { FIXTURE_WORKSPACE_ENV_METHODS: 'missing-check' },
    { FIXTURE_WORKSPACE_ENV_METHODS: 'missing' },
    { FIXTURE_API_VERSION: '1' },
    { FIXTURE_API_VERSION: '1', FIXTURE_WORKSPACE_ENV_METHODS: 'force-present' },
  ]) expect(feature(env), JSON.stringify(env)).toBe('sdk-missing')
  for (const env of [
    { FIXTURE_HOST: 'absent' },
    { FIXTURE_API_VERSION: '3' },
  ]) {
    const result = scene.run(['--config', scene.config, '--json', 'doctor'], env)
    expect(result.status, result.stdout + result.stderr).toBe(4)
    expect(JSON.parse(result.stdout).value.nativeCapabilities.features['workspace.environment']).toBe('not-verified')
  }
})

test('explicit CLI profile and home win over environment and config; environment wins over config', () => {
  const cli = scene.run(['host', 'status', '--json', '--config', scene.config, '--profile', scene.profile, '--dsh-home', scene.dshHome],
    { DSH_HOME: '/wrong', DSH_PI_CTL_PROFILE: 'wrong' })
  expect(cli.status, cli.stdout + cli.stderr).toBe(0)
  const config = join(scene.root, 'wrong.toml')
  writeFileSync(config, `profile="wrong"\ndsh_home="/wrong"\ndsh_anchor=${JSON.stringify(scene.anchor)}\n`)
  const env = scene.run(['--config', config, '--json', 'host', 'status'], { DSH_HOME: scene.dshHome, DSH_PI_CTL_PROFILE: scene.profile })
  expect(env.status, env.stdout + env.stderr).toBe(0)
  expect(scene.calls().filter(row => row.method === 'attach').map(row => row.args)).toEqual([[scene.profile, scene.anchor, scene.dshHome], [scene.profile, scene.anchor, scene.dshHome]])
})

test('default XDG config is read without searching the working directory', () => {
  const path = join(scene.env.XDG_CONFIG_HOME, 'dsh-pi-ctl', 'config.toml')
  mkdirSync(dirname(path), { recursive: true })
  renameSync(scene.config, path)
  const result = scene.run(['host', 'status', '--json'])
  expect(result.status, result.stdout + result.stderr).toBe(0)
})

test('missing or malformed explicit config and unsafe profile fail before any attach', () => {
  const missing = scene.run(['--config', join(scene.root, 'missing'), '--json', 'doctor'])
  expect(missing.status).toBe(2)
  const traversal = scene.run(['--config', scene.config, '--profile', '../other', '--json', 'doctor'])
  expect(traversal.status).toBe(2)
  writeFileSync(scene.config, 'profile = [')
  const malformed = scene.run(['--config', scene.config, '--json', 'doctor'])
  expect(malformed.status).toBe(2)
  expect(scene.calls()).toEqual([])
})

test('invalid profile in config.toml fails closed even when CLI or environment overrides it', () => {
  const invalid = `profile = "../evil"\ndsh_home=${JSON.stringify(scene.dshHome)}\ndsh_anchor=${JSON.stringify(scene.anchor)}\n`
  writeFileSync(scene.config, invalid)
  for (const [name, args, env] of [
    ['cli', ['--profile', scene.profile], {}],
    ['environment', [], { DSH_PI_CTL_PROFILE: scene.profile }],
  ]) {
    const result = scene.run(['--config', scene.config, ...args, '--json', 'doctor'], env)
    expect(result.status, name + result.stdout + result.stderr).toBe(2)
    expect(JSON.parse(result.stdout)).toMatchObject({ kind: 'error', code: 'CTL_PROFILE_REQUIRED' })
    expect(scene.calls()).toEqual([])
  }
  const set = scene.run(['--config', scene.config, '--json', 'config', 'set', 'dsh_home', '/tmp/other'])
  expect(set.status).toBe(2)
  expect(readFileSync(scene.config, 'utf8')).toBe(invalid)
})

test('a resolved ancestor SDK cannot substitute for the selected profile installation', () => {
  const ancestor = join(scene.dshHome, 'node_modules', '@xmoon76', 'dsh-pi-tui')
  mkdirSync(dirname(ancestor), { recursive: true })
  renameSync(scene.sdkDir, ancestor)
  const result = scene.run(['--config', scene.config, '--json', 'doctor'])
  expect(result.status).toBe(4)
  expect(JSON.parse(result.stdout)).toMatchObject({ kind: 'error', code: 'CTL_DISCOVERY_FAILED', value: {
    nativeCapabilities: { baseline: 'not-verified', features: { 'session.search.content': 'not-verified', 'session.fork': 'not-verified', 'file.list': 'not-verified', 'mcp.manager': 'not-verified', schedule: 'not-verified' } },
  } })
  expect(scene.calls()).toEqual([])
})

test('the selected package must export the public Native Client entry', () => {
  const path = join(scene.sdkDir, 'package.json')
  const pkg = JSON.parse(readFileSync(path, 'utf8'))
  delete pkg.exports['./native-client']
  writeFileSync(path, JSON.stringify(pkg))
  const result = scene.run(['--config', scene.config, '--json', 'doctor'])
  expect(result.status).toBe(4)
  expect(JSON.parse(result.stdout)).toMatchObject({ kind: 'error', code: 'CTL_DISCOVERY_FAILED', value: {
    nativeCapabilities: { baseline: 'not-verified', features: { 'session.search.content': 'not-verified', 'session.fork': 'not-verified', 'file.list': 'not-verified', 'mcp.manager': 'not-verified', schedule: 'not-verified' } },
  } })
  expect(scene.calls()).toEqual([])
})

test.skipIf(process.platform === 'win32')('a public Native entry symlink in the installed package is accepted', () => {
  const entry = join(scene.sdkDir, 'index.mjs')
  const outside = join(scene.root, 'outside.mjs')
  renameSync(entry, outside)
  symlinkSync(outside, entry)
  const result = scene.run(['--config', scene.config, '--json', 'doctor'])
  expect(result.status, result.stdout + result.stderr).toBe(0)
  expect(JSON.parse(result.stdout)).toMatchObject({ kind: 'ok', value: {
    sdkVersion: '1.0.0',
    nativeCapabilities: { baseline: 'admitted' },
  } })
  expect(scene.calls().map(row => row.method)).toEqual(['attach', 'close'])
})

test('Native admission requires a stable semantic baseline, API 1 or 2 and a callable attach export', () => {
  const path = join(scene.sdkDir, 'package.json')
  const pkg = JSON.parse(readFileSync(path, 'utf8'))
  const entry = join(scene.sdkDir, 'index.mjs')
  const source = readFileSync(entry, 'utf8')
  for (const [apiVersion, version] of [[1, '0.7.1'], [2, '0.8.0']]) {
    writeFileSync(path, JSON.stringify({ ...pkg, version }))
    writeFileSync(entry, source)
    const result = scene.run(['--config', scene.config, '--json', 'doctor'], { FIXTURE_API_VERSION: String(apiVersion) })
    expect(result.status, result.stdout + result.stderr).toBe(0)
    expect(JSON.parse(result.stdout)).toMatchObject({ kind: 'ok', value: {
      sdkVersion: version, apiVersion, nativeCapabilities: { baseline: 'admitted' },
    } })
  }
  const start = scene.calls().length
  for (const [version, env, module] of [
    ['0.8.0', { FIXTURE_API_VERSION: '3' }, source],
    ['0.8.0', { FIXTURE_API_VERSION: '0' }, source],
    ['0.8.0', { FIXTURE_API_VERSION: 'api-two' }, source],
    ['0.5.9', {}, source],
    ['0.6.1-rc.1', {}, source],
    ['0.8.0', {}, source.replace('export async function attachNativeClient', 'async function attachNativeClient')],
  ]) {
    writeFileSync(path, JSON.stringify({ ...pkg, version }))
    writeFileSync(entry, module)
    const result = scene.run(['--config', scene.config, '--json', 'doctor'], env)
    expect(result.status, result.stdout + result.stderr).toBe(4)
    expect(JSON.parse(result.stdout)).toMatchObject({ kind: 'error', code: 'CTL_SDK_INCOMPATIBLE', value: {
      sdkVersion: version,
      nativeCapabilities: { baseline: 'incompatible', features: { 'session.search.content': 'not-verified', 'session.fork': 'not-verified', 'file.list': 'not-verified', 'mcp.manager': 'not-verified', schedule: 'not-verified' } },
    } })
  }
  expect(scene.calls().slice(start)).toEqual([])
})

test.skipIf(process.platform === 'win32')('a real package-bin symlink is accepted but a nearby unrelated executable is not', () => {
  const bin = join(scene.root, 'bin')
  mkdirSync(bin)
  symlinkSync(join(dirname(scene.anchor), 'bin.js'), join(bin, 'dsh'))
  writeFileSync(scene.config, `profile="${scene.profile}"\ndsh_home=${JSON.stringify(scene.dshHome)}\n`)
  const result = scene.run(['--config', scene.config, '--json', 'host', 'status'], { PATH: bin })
  expect(result.status, result.stdout + result.stderr).toBe(0)
  const unrelated = join(scene.root, 'runtime', 'node_modules', '.bin')
  mkdirSync(unrelated)
  writeFileSync(join(unrelated, 'dsh'), '#!/bin/sh\nexit 0\n', { mode: 0o755 })
  const rejected = scene.run(['--config', scene.config, '--json', 'doctor'], { PATH: unrelated })
  expect(rejected.status).toBe(4)
  expect(scene.calls().filter(row => row.method === 'attach')).toHaveLength(1)
})

test.skipIf(process.platform === 'win32')('recognized package-manager shim targets must match the resolved DSH package bin', () => {
  const bin = join(scene.root, 'runtime', 'node_modules', '.bin')
  mkdirSync(bin)
  writeFileSync(scene.config, `profile="${scene.profile}"\ndsh_home=${JSON.stringify(scene.dshHome)}\n`)
  for (const marker of ['# aube-bin-shim v2 target=', '# cmd-shim-target=']) {
    writeFileSync(join(bin, 'dsh'), '#!/bin/sh\n' + marker + '../@deepseek-ai/dsh/bin.js\n', { mode: 0o755 })
    const result = scene.run(['--config', scene.config, '--json', 'host', 'status'], { PATH: bin })
    expect(result.status, result.stdout + result.stderr).toBe(0)
  }
  writeFileSync(join(bin, 'other'), '#!/bin/sh\n', { mode: 0o755 })
  writeFileSync(join(bin, 'dsh'), '#!/bin/sh\n# cmd-shim-target=other\n', { mode: 0o755 })
  const rejected = scene.run(['--config', scene.config, '--json', 'doctor'], { PATH: bin })
  expect(rejected.status).toBe(4)
  expect(scene.calls().filter(row => row.method === 'attach')).toHaveLength(2)
})

test('doctor preserves the SDK host and wire refusal without observing capabilities', () => {
  for (const [env, code] of [
    [{ FIXTURE_HOST: 'absent' }, 'NATIVE_CLIENT_HOST_UNAVAILABLE'],
    [{ FIXTURE_ATTACH_ERROR: 'HOST_PROTOCOL_INCOMPATIBLE' }, 'HOST_PROTOCOL_INCOMPATIBLE'],
  ]) {
    const start = scene.calls().length
    const result = scene.run(['--config', scene.config, '--json', 'doctor'], env)
    expect(result.status).toBe(4)
    expect(JSON.parse(result.stdout)).toMatchObject({ kind: 'error', code, value: {
      apiVersion: 2,
      nativeCapabilities: { baseline: 'not-verified', features: { 'session.search.content': 'not-verified', 'session.fork': 'not-verified', 'file.list': 'not-verified', 'mcp.manager': 'not-verified', schedule: 'not-verified' } },
    } })
    expect(scene.calls().slice(start).map(row => row.method)).toEqual(['attach'])
  }
})

test('status and doctor preserve a disconnected carrier identity instead of claiming readiness', () => {
  const status = scene.run(['--config', scene.config, '--json', 'host', 'status'], { FIXTURE_TRANSPORT: 'reconnecting' })
  expect(status.status).toBe(4)
  expect(JSON.parse(status.stdout)).toMatchObject({ kind: 'ok', value: { transport: 'reconnecting', identity: { hostPid: 123 } } })
  const doctor = scene.run(['--config', scene.config, '--json', 'doctor'], { FIXTURE_TRANSPORT: 'reconnecting' })
  expect(doctor.status).toBe(4)
  expect(JSON.parse(doctor.stdout)).toMatchObject({ kind: 'ok', value: {
    host: { transport: 'reconnecting', identity: { hostPid: 123 } },
    nativeCapabilities: { baseline: 'admitted', features: { 'session.search.content': 'sdk-present', 'session.fork': 'sdk-present', 'file.list': 'sdk-present', 'mcp.manager': 'sdk-present', schedule: 'sdk-present' } },
  } })
  const failed = scene.run(['--config', scene.config, '--json', 'doctor'], { FIXTURE_STATUS: 'unavailable' })
  expect(failed.status).toBe(4)
  expect(JSON.parse(failed.stdout)).toMatchObject({ kind: 'error', code: 'NATIVE_CLIENT_FATAL', value: {
    nativeCapabilities: { baseline: 'not-verified', features: { 'session.search.content': 'not-verified', 'session.fork': 'not-verified', 'file.list': 'not-verified', 'mcp.manager': 'not-verified', schedule: 'not-verified' } },
  } })
  expect(scene.calls().map(row => row.method)).toEqual(['attach', 'close', 'attach', 'close', 'attach', 'close'])
})

test('the installed SDK decides Runtime and wire compatibility, while doctor preserves local facts', () => {
  const pkg = JSON.parse(readFileSync(scene.anchor, 'utf8'))
  writeFileSync(scene.anchor, JSON.stringify({ ...pkg, version: '0.2.1-rc.5' }))
  const run = (args, env) => scene.run(['--config', scene.config, '--json', ...args], env)
  const result = run(['doctor'], { FIXTURE_ATTACH_ERROR: 'NATIVE_CLIENT_UNSUPPORTED_DSH' })
  expect(result.status).toBe(4)
  expect(JSON.parse(result.stdout)).toMatchObject({
    code: 'NATIVE_CLIENT_UNSUPPORTED_DSH',
    value: { dshVersion: '0.2.1-rc.5', sdkVersion: '1.0.0', tui: { installed: true, enabled: true, compatibility: 'not-checked' },
      nativeCapabilities: { baseline: 'not-verified', features: { 'session.search.content': 'not-verified', 'session.fork': 'not-verified', 'file.list': 'not-verified', 'mcp.manager': 'not-verified', schedule: 'not-verified' } },
    },
  })
  expect(scene.calls()).toEqual([{ method: 'attach', args: [scene.profile, scene.anchor, scene.dshHome] }])
  const env = { FIXTURE_PROTOCOL: 'fixture/compatible-wire' }
  const list = run(['session', 'list'], env)
  expect(list.status, list.stdout + list.stderr).toBe(0)
  expect(JSON.parse(list.stdout)).toMatchObject({ kind: 'ok', value: [{ sessionId: 'one' }] })
  const status = run(['host', 'status'], env)
  expect(status.status, status.stdout + status.stderr).toBe(0)
  expect(JSON.parse(status.stdout)).toMatchObject({ kind: 'ok', value: { identity: { protocol: env.FIXTURE_PROTOCOL } } })
  expect(scene.calls().map(row => row.method)).toEqual(['attach', 'attach', 'listSessions', 'close', 'attach', 'close'])
})

test('doctor with no Profile reports actual candidates without persisting or attaching', () => {
  const config = `dsh_home=${JSON.stringify(scene.dshHome)}\ndsh_anchor=${JSON.stringify(scene.anchor)}\n`
  writeFileSync(scene.config, config)
  const result = scene.run(['--config', scene.config, '--json', 'doctor'])
  expect(result.status).toBe(2)
  expect(JSON.parse(result.stdout)).toMatchObject({ code: 'CTL_PROFILE_REQUIRED', value: { profile: null, profiles: [{ name: scene.profile, selectable: true }] } })
  expect(readFileSync(scene.config, 'utf8')).toBe(config)
  expect(scene.calls()).toEqual([])
})

test('config select saves an explicit Profile without persisting an implicit default dsh_home', async () => {
  const saved = { DSH_HOME: process.env.DSH_HOME, DSH_PI_CTL_PROFILE: process.env.DSH_PI_CTL_PROFILE }
  delete process.env.DSH_HOME
  delete process.env.DSH_PI_CTL_PROFILE
  try {
    const configPath = join(scene.root, 'select-config.toml')
    writeFileSync(configPath, `dsh_anchor=${JSON.stringify(scene.anchor)}\n`)
    const config = {
      configPath, dshAnchor: scene.anchor, stored: { dsh_anchor: scene.anchor },
      sources: { profile: 'default', dsh_home: 'default', dsh_anchor: 'file' },
    }
    const selected = await selectProfile(config, true, new AbortController().signal, true)
    expect(selected).toMatchObject({ profile: scene.profile, dshHome: scene.dshHome })
    const savedText = readFileSync(configPath, 'utf8')
    expect(savedText).toContain(`profile = "${scene.profile}"`)
    expect(savedText).not.toContain('dsh_home')
    const explicit = await selectProfile({
      ...config,
      stored: { dsh_anchor: scene.anchor },
      sources: { profile: 'default', dsh_home: 'cli', dsh_anchor: 'file' },
    }, true, new AbortController().signal, true)
    expect(explicit.dshHome).toBe(scene.dshHome)
    expect(readFileSync(configPath, 'utf8')).toContain('dsh_home')
  } finally {
    if (saved.DSH_HOME === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = saved.DSH_HOME
    if (saved.DSH_PI_CTL_PROFILE === undefined) delete process.env.DSH_PI_CTL_PROFILE
    else process.env.DSH_PI_CTL_PROFILE = saved.DSH_PI_CTL_PROFILE
  }
})
