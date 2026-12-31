import { afterEach, beforeEach, expect, test } from 'vitest'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { consumer } from './support/consumer.mjs'
import { loadConfig } from '../dist/config.js'
import { smartInstall } from '../dist/install.js'
import { selectProfile } from '../dist/profiles.js'

let scene
const remoteScene = (options = {}) => consumer({ remoteExports: ['attach', 'login', 'logout'], ...options })
const runJson = (target, args, env = {}) => target.run(['--config', target.config, '--json', ...args], env)
const body = result => JSON.parse(result.stdout)
const methods = calls => calls.map(row => row.method)
const writeBase = (target, extra = '') => writeFileSync(target.config, `profile = ${JSON.stringify(target.profile)}\ndsh_home = ${JSON.stringify(target.dshHome)}\ndsh_anchor = ${JSON.stringify(target.anchor)}\n${extra}`)

beforeEach(() => { scene = remoteScene() })
afterEach(() => scene.close())

async function waitFor(description, predicate) {
  const deadline = Date.now() + 4000
  for (;;) {
    if (predicate()) return
    if (Date.now() >= deadline) throw Error(description)
    await delay(10)
  }
}

test('nested Host config supports dotted get/set/unset with canonical URLs, local defaults and schema errors', { timeout: 15_000 }, () => {
  const local = runJson(scene, ['config', 'get', 'hosts'])
  expect(local.status, local.stderr + local.stdout).toBe(0)
  expect(body(local).value).toEqual({ value: { local: {} }, source: 'default' })
  expect(body(runJson(scene, ['config', 'get', 'default_host'])).value).toEqual({ value: 'local', source: 'default' })
  expect(body(runJson(scene, ['config', 'get', 'hosts.local'])).value).toEqual({ value: {}, source: 'default' })
  expect(body(runJson(scene, ['config', 'get', 'hosts.local.url'])).value).toEqual({ value: null, source: 'default' })
  expect(body(runJson(scene, ['config', 'get', 'hosts.lab.url'])).value).toEqual({ value: null, source: 'default' })

  const lab = runJson(scene, ['config', 'set', 'hosts.lab.url', 'https://Lab.Example.INVALID/dsh'])
  expect(lab.status, lab.stderr + lab.stdout).toBe(0)
  expect(body(lab).value).toMatchObject({ key: 'hosts.lab.url', stored: 'https://lab.example.invalid/dsh/' })
  expect(body(runJson(scene, ['config', 'get', 'hosts.lab.url'])).value).toEqual({ value: 'https://lab.example.invalid/dsh/', source: 'file' })
  expect(body(runJson(scene, ['config', 'get', 'hosts.lab'])).value).toEqual({ value: { url: 'https://lab.example.invalid/dsh/' }, source: 'file' })
  expect(body(runJson(scene, ['config', 'get', 'hosts'])).value).toEqual({
    value: { local: {}, lab: { url: 'https://lab.example.invalid/dsh/' } }, source: 'file',
  })

  const upper = runJson(scene, ['config', 'set', 'hosts.Lab.url', 'https://upper.example/'])
  expect(upper.status).toBe(0)
  expect(body(runJson(scene, ['config', 'get', 'hosts'])).value.value).toHaveProperty('Lab.url', 'https://upper.example/')
  expect(readFileSync(scene.config, 'utf8')).toContain('[hosts.Lab]')

  const setDefault = runJson(scene, ['config', 'set', 'default_host', 'lab'])
  expect(setDefault.status, setDefault.stderr + setDefault.stdout).toBe(0)
  expect(body(setDefault).value).toMatchObject({ key: 'default_host', stored: 'lab' })
  expect(body(runJson(scene, ['config', 'get', 'default_host'])).value).toEqual({ value: 'lab', source: 'file' })
  expect(runJson(scene, ['config', 'set', 'default_host', 'https://lab.example/']).status).toBe(2)
  expect(runJson(scene, ['config', 'set', 'default_host', 'missing']).status).toBe(2)
  expect(body(runJson(scene, ['config', 'set', 'default_host', 'local'])).value).toMatchObject({ key: 'default_host', stored: 'local' })
  expect(body(runJson(scene, ['config', 'set', 'default_host', 'lab'])).value.stored).toBe('lab')

  for (const args of [
    ['config', 'set', 'hosts.local.url', 'https://local.example/'],
    ['config', 'set', 'hosts', 'https://x.example/'],
    ['config', 'set', 'hosts.lab', 'https://x.example/'],
    ['config', 'set', 'hosts.bad key.url', 'https://x.example/'],
    ['config', 'set', 'hosts.lab.extra', 'x'],
    ['config', 'unset', 'hosts.local'],
    ['config', 'unset', 'hosts.lab.url'],
    ['config', 'unset', 'hosts'],
    ['config', 'unset', 'hosts.lab'],
    ['config', 'get', 'hosts.lab.extra'],
  ]) {
    const result = runJson(scene, args)
    expect(result.status, args.join(' ')).toBe(2)
    expect(body(result)).toMatchObject({ kind: 'error', code: 'CTL_CONFIG_FIELD' })
  }
  const secretUrl = runJson(scene, ['config', 'set', 'hosts.lab.url', 'https://user:secret-token@lab.example/'])
  expect(secretUrl.status).toBe(2)
  expect(secretUrl.stdout + secretUrl.stderr).not.toContain('secret-token')
  expect(body(runJson(scene, ['config', 'get', 'hosts.lab.url'])).value.value).toBe('https://lab.example.invalid/dsh/')

  const scalarSet = runJson(scene, ['config', 'set', 'dsh_home', '/new/home'])
  expect(scalarSet.status).toBe(0)
  const storedHome = body(scalarSet).value.stored
  const preserved = readFileSync(scene.config, 'utf8')
  expect(preserved).toContain('default_host = "lab"')
  expect(preserved).toContain('[hosts.lab]')
  expect(preserved).toContain('[hosts.Lab]')
  expect(preserved).toContain('dsh_home = ' + JSON.stringify(storedHome))

  expect(runJson(scene, ['config', 'unset', 'hosts.lab']).status).toBe(2)
  expect(runJson(scene, ['config', 'unset', 'default_host']).status).toBe(0)
  const removed = runJson(scene, ['config', 'unset', 'hosts.lab'])
  expect(removed.status).toBe(0)
  const afterRemove = body(runJson(scene, ['config', 'get', 'hosts'])).value.value
  expect(afterRemove).toEqual({ local: {}, Lab: { url: 'https://upper.example/' } })
  expect(scene.calls()).toEqual([])
})

test('malformed config, URLs and TOML never echo secrets or dispatch; dangling default is visible and repairable offline', () => {
  const base = `profile = ${JSON.stringify(scene.profile)}\ndsh_home = ${JSON.stringify(scene.dshHome)}\ndsh_anchor = ${JSON.stringify(scene.anchor)}\n`
  for (const [text, secret] of [
    [base + '[hosts.lab]\nurl = "https://user:secret-token@lab.example/"\n', 'secret-token'],
    ['profile = ["secret-token"\n', 'secret-token'],
    [base + '[hosts.lab]\nurl = "https://lab.example/"\nextra = true\n', 'extra'],
    [base + '[hosts.local]\nurl = "https://local.example/"\n', 'local.example'],
    [base + 'default_host = "bad key"\n', 'bad key'],
    [base + '[hosts."bad key"]\nurl = "https://lab.example/"\n', 'bad key'],
  ]) {
    writeFileSync(scene.config, text)
    const result = runJson(scene, ['host', 'status'])
    expect(result.status, text).toBe(2)
    expect(result.stdout + result.stderr).not.toContain(secret)
  }
  expect(scene.calls()).toEqual([])

  writeFileSync(scene.config, base + '[hosts.lab]\nurl = "https://secret-token@lab.example/"\nbroken = [\n')
  const parseError = runJson(scene, ['config'])
  expect(parseError.status).toBe(2)
  const parseBody = body(parseError)
  expect(parseBody.code).toBe('CTL_CONFIG_PARSE')
  expect(parseBody.message).toMatch(/invalid TOML configuration at line \d+, column \d+: /)
  expect(parseBody.message).not.toContain('secret-token')

  writeBase(scene, 'default_host = "lab"\n')
  expect(body(runJson(scene, ['config', 'get', 'default_host'])).value).toEqual({ value: 'lab', source: 'file' })
  expect(body(runJson(scene, ['config', 'get', 'hosts'])).value).toEqual({ value: { local: {} }, source: 'default' })
  expect(runJson(scene, ['host', 'status']).status).toBe(2)
  expect(scene.calls()).toEqual([])
  const restoredEntry = runJson(scene, ['config', 'set', 'hosts.lab.url', 'https://lab.example/dsh'])
  expect(restoredEntry.status, restoredEntry.stderr).toBe(0)
  const repaired = runJson(scene, ['host', 'status'])
  expect(repaired.status, repaired.stderr).toBe(0)
  expect(body(repaired).value.identity).toMatchObject({ kind: 'remote', scopeId: 'scope', instanceId: 'instance', hostPlatform: 'linux' })
  expect(body(repaired).value.identity).not.toHaveProperty('hostPid')
  expect(scene.calls().filter(row => row.method === 'attachRemote').at(-1).args.slice(0, 4)).toEqual([
    scene.profile, scene.anchor, scene.dshHome, 'https://lab.example/dsh/',
  ])
  expect(runJson(scene, ['config', 'unset', 'default_host']).status).toBe(0)
  const startLocal = scene.calls().length
  const localStatus = runJson(scene, ['host', 'status'])
  expect(localStatus.status, localStatus.stderr).toBe(0)
  expect(body(localStatus).value.identity.hostPid).toBe(123)
  expect(scene.calls().slice(startLocal).filter(row => row.method === 'attach')).toHaveLength(1)
})

test('Remote URLs accept @ in path segments while still rejecting credentials', () => {
  const set = runJson(scene, ['config', 'set', 'hosts.team.url', 'https://Host.Example/team@v1'])
  expect(set.status, set.stderr + set.stdout).toBe(0)
  expect(body(set).value).toMatchObject({ key: 'hosts.team.url', stored: 'https://host.example/team@v1/' })
  expect(body(runJson(scene, ['config', 'get', 'hosts.team.url'])).value).toEqual({
    value: 'https://host.example/team@v1/', source: 'file',
  })
  for (const args of [
    ['--host', 'https://host.example/team@v1', 'host', 'status'],
    ['--host', 'team', 'host', 'status'],
  ]) {
    const start = scene.calls().length
    const result = runJson(scene, args)
    expect(result.status, args.join(' ') + result.stderr).toBe(0)
    expect(scene.calls().slice(start).filter(row => row.method === 'attachRemote').at(-1).args.slice(0, 4)).toEqual([
      scene.profile, scene.anchor, scene.dshHome, 'https://host.example/team@v1/',
    ])
  }
  const credentials = runJson(scene, ['config', 'set', 'hosts.team.url', 'https://user:secret-token@host.example/team'])
  expect(credentials.status).toBe(2)
  expect(credentials.stdout + credentials.stderr).not.toContain('secret-token')
})

test('explicit --config isolates Host targets, alias and raw canonical URLs agree, and no default stays Local', () => {
  writeBase(scene, 'default_host = "lab"\n[hosts.lab]\nurl = "https://lab.example/dsh"\n')
  const other = join(scene.root, 'other.toml')
  writeFileSync(other, `profile = ${JSON.stringify(scene.profile)}\ndsh_home = ${JSON.stringify(scene.dshHome)}\ndsh_anchor = ${JSON.stringify(scene.anchor)}\ndefault_host = "other"\n[hosts.other]\nurl = "https://other.example/prefix"\n`)
  const view = scene.run(['--config', other, '--json', 'config', 'get', 'hosts'])
  expect(view.status, view.stderr).toBe(0)
  expect(body(view).value.value).toEqual({ local: {}, other: { url: 'https://other.example/prefix/' } })
  const otherStatus = scene.run(['--config', other, '--json', 'host', 'status'])
  expect(otherStatus.status, otherStatus.stderr).toBe(0)
  expect(scene.calls().filter(row => row.method === 'attachRemote').at(-1).args[3]).toBe('https://other.example/prefix/')
  expect(methods(scene.calls())).toEqual(['attachRemote', 'close'])

  for (const args of [['--host', 'lab', 'host', 'status'], ['--host', 'https://lab.example/dsh', 'host', 'status']]) {
    const result = runJson(scene, args)
    expect(result.status, result.stderr).toBe(0)
  }
  expect(scene.calls().filter(row => row.method === 'attachRemote').slice(-2).map(row => row.args[3])).toEqual([
    'https://lab.example/dsh/', 'https://lab.example/dsh/',
  ])
  expect(body(runJson(scene, ['config', 'get', 'hosts'])).value.value).toEqual({ local: {}, lab: { url: 'https://lab.example/dsh/' } })

  writeBase(scene, '[hosts.Lab]\nurl = "https://upper.example/"\n')
  const startUpper = scene.calls().length
  const upper = runJson(scene, ['--host', 'Lab', 'host', 'status'])
  expect(upper.status, upper.stderr).toBe(0)
  expect(scene.calls().slice(startUpper).filter(row => row.method === 'attachRemote').at(-1).args[3]).toBe('https://upper.example/')
  const lower = runJson(scene, ['--host', 'lab', 'host', 'status'])
  expect(lower.status).toBe(2)

  writeBase(scene, '[hosts.lab]\nurl = "https://lab.example/"\n')
  const start = scene.calls().length
  const noDefault = runJson(scene, ['host', 'status'])
  expect(noDefault.status, noDefault.stderr).toBe(0)
  expect(body(noDefault).value.identity.hostPid).toBe(123)
  expect(methods(scene.calls().slice(start))).toEqual(['attach', 'close'])

  const fresh = join(scene.root, 'fresh', 'nested.toml')
  const created = scene.run(['--config', fresh, '--json', 'config', 'set', 'hosts.lab.url', 'https://lab.example/'])
  expect(created.status, created.stderr).toBe(0)
  expect(readFileSync(fresh, 'utf8')).toContain('[hosts.lab]')
})

test('profile selection preserves the latest Host map and default during save', async () => {
  const file = join(scene.root, 'select-hosts.toml')
  writeFileSync(file, `dsh_home = ${JSON.stringify(scene.dshHome)}\ndsh_anchor = ${JSON.stringify(scene.anchor)}\ndefault_host = "lab"\n[hosts.lab]\nurl = "https://lab.example/"\n`)
  const config = loadConfig({ config: file }, {})
  const selected = await selectProfile(config, true, new AbortController().signal, true)
  expect(selected.profile).toBe(scene.profile)
  const saved = readFileSync(file, 'utf8')
  expect(saved).toContain(`profile = "${scene.profile}"`)
  expect(saved).toContain('default_host = "lab"')
  expect(saved).toContain('[hosts.lab]')
  expect(saved).toContain('url = "https://lab.example/"')
  expect(scene.calls()).toEqual([])
})

test('explicit Host key, raw canonical URL, stored default and local precedence select the exact endpoint', () => {
  writeFileSync(scene.config, `profile = ${JSON.stringify(scene.profile)}\ndsh_home = ${JSON.stringify(scene.dshHome)}\ndsh_anchor = ${JSON.stringify(scene.anchor)}\ndefault_host = "lab"\n[hosts.lab]\nurl = "https://lab.example.invalid/dsh"\n`)
  for (const [args, expected] of [
    [['host', 'status'], 'https://lab.example.invalid/dsh/'],
    [['--host', 'lab', 'host', 'status'], 'https://lab.example.invalid/dsh/'],
    [['--host', 'https://raw.example.invalid/dsh', 'host', 'status'], 'https://raw.example.invalid/dsh/'],
    [['--host=https://raw.example.invalid/dsh', 'host', 'status'], 'https://raw.example.invalid/dsh/'],
  ]) {
    const start = scene.calls().length
    const result = runJson(scene, args)
    expect(result.status, args.join(' ') + result.stderr).toBe(0)
    const calls = scene.calls().slice(start)
    expect(calls.filter(row => row.method === 'attachRemote').at(-1).args).toEqual([
      scene.profile, scene.anchor, scene.dshHome, expected, {},
    ])
    expect(calls.some(row => row.method === 'attach')).toBe(false)
    expect(calls.filter(row => row.method === 'close')).toHaveLength(1)
  }
  const localResult = runJson(scene, ['--host', 'local', 'host', 'status'])
  expect(localResult.status, localResult.stderr).toBe(0)
  expect(body(localResult).value.identity).toEqual({ protocol: 'dsh-pi-tui/local/3', hostPid: 123, scopeId: 'scope', instanceId: 'instance' })
  expect(scene.calls().filter(row => row.method === 'attach').at(-1).args).toEqual([scene.profile, scene.anchor, scene.dshHome])
  expect(scene.calls().filter(row => row.method === 'attachRemote')).toHaveLength(4)
  expect(body(runJson(scene, ['config', 'get', 'hosts'])).value.value).toEqual({ local: {}, lab: { url: 'https://lab.example.invalid/dsh/' } })
  expect(body(runJson(scene, ['config', 'get', 'default_host'])).value.value).toBe('lab')
})

test('invalid Host selectors and missing target exports fail without Local retry or secret echo', () => {
  writeFileSync(scene.config, `profile = ${JSON.stringify(scene.profile)}\ndsh_home = ${JSON.stringify(scene.dshHome)}\ndsh_anchor = ${JSON.stringify(scene.anchor)}\n[hosts.lab]\nurl = "https://lab.example/"\n`)
  for (const selector of ['missing', 'Lab', 'https://user:secret-token@raw.example/', 'relative/path', '']) {
    const result = runJson(scene, ['--host', selector, 'host', 'status'])
    expect(result.status, selector).toBe(2)
    expect(result.stdout + result.stderr).not.toContain('secret-token')
  }
  expect(scene.calls()).toEqual([])

  for (const [code, exit] of [['REMOTE_CREDENTIAL_MISSING', 4], ['REMOTE_NATIVE_UNSUPPORTED', 4], ['HOST_PROTOCOL_INCOMPATIBLE', 4]]) {
    const start = scene.calls().length
    const result = runJson(scene, ['--host', 'lab', 'host', 'status'], { FIXTURE_REMOTE_ATTACH_ERROR: code })
    expect(result.status, code).toBe(exit)
    expect(body(result)).toMatchObject({ kind: 'error', code })
    const calls = scene.calls().slice(start)
    expect(calls.map(row => row.method)).toEqual(['attachRemote'])
    expect(calls.some(row => row.method === 'attach')).toBe(false)
  }
  const start = scene.calls().length
  const failed = runJson(scene, ['--host', 'lab', 'host', 'status'], { FIXTURE_STATUS: 'unavailable' })
  expect(failed.status).toBe(4)
  expect(body(failed)).toMatchObject({ kind: 'error', code: 'NATIVE_CLIENT_FATAL' })
  expect(scene.calls().slice(start).map(row => row.method)).toEqual(['attachRemote', 'close'])

  const old = consumer()
  try {
    writeFileSync(old.config, `profile = ${JSON.stringify(old.profile)}\ndsh_home = ${JSON.stringify(old.dshHome)}\ndsh_anchor = ${JSON.stringify(old.anchor)}\n[hosts.lab]\nurl = "https://lab.example/"\n`)
    const localOk = runJson(old, ['host', 'status'])
    expect(localOk.status, localOk.stderr).toBe(0)
    expect(methods(old.calls())).toEqual(['attach', 'close'])
    const startOld = old.calls().length
    const remoteMissing = runJson(old, ['--host', 'lab', 'host', 'status'])
    expect(remoteMissing.status).toBe(4)
    expect(body(remoteMissing)).toMatchObject({ kind: 'unsupported', code: 'CTL_SDK_CAPABILITY' })
    expect(old.calls().slice(startOld)).toEqual([])
    const doctor = runJson(old, ['--host', 'lab', 'doctor'])
    expect(doctor.status).toBe(4)
    expect(body(doctor)).toMatchObject({ kind: 'unsupported', code: 'CTL_SDK_CAPABILITY', value: { nativeCapabilities: { remoteAttach: 'sdk-missing', baseline: 'not-verified' } } })
    expect(old.calls().slice(startOld)).toEqual([])
    const doctorLocal = runJson(old, ['doctor'])
    expect(doctorLocal.status, doctorLocal.stderr).toBe(0)
    expect(body(doctorLocal).value.nativeCapabilities.remoteAttach).toBe('sdk-missing')
    expect(methods(old.calls().slice(startOld))).toEqual(['attach', 'close'])
  } finally {
    old.close()
  }

  const api1 = consumer()
  try {
    const manifest = join(api1.sdkDir, 'package.json')
    writeFileSync(manifest, JSON.stringify({ ...JSON.parse(readFileSync(manifest, 'utf8')), version: '0.7.1' }))
    writeFileSync(api1.config, `profile = ${JSON.stringify(api1.profile)}\ndsh_home = ${JSON.stringify(api1.dshHome)}\ndsh_anchor = ${JSON.stringify(api1.anchor)}\n[hosts.lab]\nurl = "https://lab.example/"\n`)
    const local = runJson(api1, ['host', 'status'], { FIXTURE_API_VERSION: '1' })
    expect(local.status, local.stderr).toBe(0)
    expect(body(local).value.identity.hostPid).toBe(123)
    const startApi1 = api1.calls().length
    const remote = runJson(api1, ['--host', 'lab', 'host', 'status'], { FIXTURE_API_VERSION: '1' })
    expect(remote.status).toBe(4)
    expect(body(remote)).toMatchObject({ kind: 'unsupported', code: 'CTL_SDK_CAPABILITY' })
    const login = api1.run(['--config', api1.config, 'remote', 'login', 'lab'], { FIXTURE_API_VERSION: '1' })
    expect(login.status).toBe(4)
    expect(body(login)).toMatchObject({ kind: 'unsupported', code: 'CTL_SDK_CAPABILITY' })
    expect(api1.calls().slice(startApi1)).toEqual([])
  } finally {
    api1.close()
  }
})

test('doctor reports selected Remote status and SDK capability separately without local daemon advice', () => {
  writeFileSync(scene.config, `profile = ${JSON.stringify(scene.profile)}\ndsh_home = ${JSON.stringify(scene.dshHome)}\ndsh_anchor = ${JSON.stringify(scene.anchor)}\ndefault_host = "lab"\n[hosts.lab]\nurl = "https://lab.example/dsh/"\n`)
  const ok = runJson(scene, ['doctor'])
  expect(ok.status, ok.stderr + ok.stdout).toBe(0)
  expect(body(ok).value).toMatchObject({
    hostTarget: { kind: 'remote', baseUrl: 'https://lab.example/dsh/' },
    nativeCapabilities: { baseline: 'admitted', remoteAttach: 'sdk-present' },
    host: { identity: { kind: 'remote', scopeId: 'scope', instanceId: 'instance' } },
  })
  expect(methods(scene.calls())).toEqual(['attachRemote', 'close'])

  const startMissing = scene.calls().length
  const missing = runJson(scene, ['doctor'], { FIXTURE_REMOTE_ATTACH_ERROR: 'REMOTE_CREDENTIAL_MISSING' })
  expect(missing.status).toBe(4)
  expect(body(missing)).toMatchObject({ kind: 'error', code: 'REMOTE_CREDENTIAL_MISSING', value: { hostTarget: { kind: 'remote' } } })
  expect(body(missing).value.guidance).toMatch(/remote login/)
  expect(body(missing).value.guidance).not.toMatch(/daemon start/)
  expect(methods(scene.calls().slice(startMissing))).toEqual(['attachRemote'])

  const startUnsupported = scene.calls().length
  const unsupported = runJson(scene, ['doctor'], { FIXTURE_REMOTE_ATTACH_ERROR: 'REMOTE_NATIVE_UNSUPPORTED' })
  expect(unsupported.status).toBe(4)
  expect(body(unsupported)).toMatchObject({
    kind: 'error', code: 'REMOTE_NATIVE_UNSUPPORTED',
    value: { nativeCapabilities: { remoteAttach: 'sdk-present' } },
  })
  expect(body(unsupported).value.guidance).toBeUndefined()
  expect(methods(scene.calls().slice(startUnsupported))).toEqual(['attachRemote'])

  const startLocal = scene.calls().length
  const local = runJson(scene, ['--host', 'local', 'doctor'])
  expect(local.status, local.stderr).toBe(0)
  expect(body(local).value).toMatchObject({
    hostTarget: { kind: 'local' },
    nativeCapabilities: { baseline: 'admitted', remoteAttach: 'sdk-present' },
    host: { identity: { hostPid: 123 } },
  })
  expect(methods(scene.calls().slice(startLocal))).toEqual(['attach', 'close'])
})

test('doctor preserves Host target errors and skips DSH guidance with or without a profile', () => {
  const base = `profile = ${JSON.stringify(scene.profile)}\ndsh_home = ${JSON.stringify(scene.dshHome)}\ndsh_anchor = ${JSON.stringify(scene.anchor)}\n`
  for (const [configText, args, code] of [
    [base, ['--host', 'missing', 'doctor'], 'CTL_INVALID_INPUT'],
    [base, ['--host', '', 'doctor'], 'CTL_INVALID_INPUT'],
    [base + 'default_host = "missing"\n', ['doctor'], 'CTL_CONFIG_FIELD'],
    [`dsh_home = ${JSON.stringify(scene.dshHome)}\ndsh_anchor = ${JSON.stringify(scene.anchor)}\n`, ['--host', 'missing', 'doctor'], 'CTL_INVALID_INPUT'],
    [`dsh_home = ${JSON.stringify(scene.dshHome)}\ndsh_anchor = ${JSON.stringify(scene.anchor)}\ndefault_host = "missing"\n`, ['doctor'], 'CTL_CONFIG_FIELD'],
  ]) {
    writeFileSync(scene.config, configText)
    const result = runJson(scene, args)
    const expected = body(result)
    expect(result.status, args.join(' ')).toBe(2)
    expect(expected).toMatchObject({ kind: 'error', code })
    expect(expected.value.guidance).toBeUndefined()
    expect(expected.value.dshAnchor).toBeUndefined()
    expect(expected.value.hostTarget).toBeUndefined()
    expect(result.stdout + result.stderr).not.toMatch(/Install or repair DSH|Specify --profile/)
    expect(readFileSync(scene.config, 'utf8')).toBe(configText)
  }
  expect(scene.calls()).toEqual([])
})

test('remote login and logout use explicit positional targets, preserve receipts and capability boundaries', () => {
  writeFileSync(scene.config, `profile = ${JSON.stringify(scene.profile)}\ndsh_home = ${JSON.stringify(scene.dshHome)}\ndsh_anchor = ${JSON.stringify(scene.anchor)}\n[hosts.lab]\nurl = "https://lab.example.invalid/dsh"\n`)
  const login = scene.run(['--config', scene.config, 'remote', 'login', 'lab'])
  expect(login.status, login.stderr + login.stdout).toBe(0)
  expect(body(login)).toEqual({
    kind: 'committed',
    value: {
      kind: 'persisted',
      identity: { kind: 'remote', scopeId: 'scope', instanceId: 'instance', protocol: 'dsh-pi-tui/remote/2', dshVersion: '0.4.0-rc.1', bundleVersion: '0.8.0', buildId: 'fixture-build', hostPlatform: 'linux' },
    },
  })
  expect(scene.calls()).toEqual([
    { method: 'loginNativeRemote', args: [scene.profile, scene.anchor, scene.dshHome, 'https://lab.example.invalid/dsh/', false, false, true] },
    { method: 'exit.dshHome', args: [null] },
  ])
  expect(scene.calls().some(row => row.method === 'attach' || row.method === 'close')).toBe(false)

  const startRaw = scene.calls().length
  const raw = scene.run(['--config', scene.config, 'remote', 'login', 'https://raw.example.invalid/dsh'], { FIXTURE_LOGIN_KIND: 'already-authenticated' })
  expect(raw.status, raw.stderr).toBe(0)
  expect(body(raw).kind).toBe('ok')
  expect(body(raw).value.kind).toBe('already-authenticated')
  expect(scene.calls().slice(startRaw).filter(row => row.method === 'loginNativeRemote')[0].args[3]).toBe('https://raw.example.invalid/dsh/')

  const startRelogin = scene.calls().length
  const relogin = scene.run(['--config', scene.config, 'remote', 'login', 'lab', '--relogin'])
  expect(relogin.status, relogin.stderr).toBe(0)
  expect(scene.calls().slice(startRelogin).filter(row => row.method === 'loginNativeRemote')[0].args.slice(4, 6)).toEqual([true, true])

  const logout = runJson(scene, ['remote', 'logout', 'lab'])
  expect(logout.status, logout.stderr).toBe(0)
  expect(body(logout)).toEqual({ kind: 'committed', value: 'removed' })
  expect(methods(scene.calls().slice(-2))).toEqual(['logoutNativeRemote', 'exit.dshHome'])
  expect(scene.calls().slice(-2)[0].args).toEqual([scene.profile, scene.anchor, scene.dshHome, 'https://lab.example.invalid/dsh/', true])
  expect(body(runJson(scene, ['remote', 'logout', 'https://raw.example.invalid/dsh'], { FIXTURE_LOGOUT: 'absent' }))).toEqual({ kind: 'ok', value: 'absent' })

  const startRejects = scene.calls().length
  const jsonLogin = scene.run(['--config', scene.config, '--json', 'remote', 'login', 'lab'])
  expect(jsonLogin.status).toBe(2)
  expect(body(jsonLogin)).toMatchObject({ kind: 'error', code: 'CTL_INVALID_INPUT' })
  for (const args of [
    ['remote', 'login', 'local'],
    ['remote', 'login', 'missing'],
    ['remote', 'logout', 'local'],
    ['remote', 'logout', 'missing'],
    ['--host', 'lab', 'remote', 'login', 'lab'],
    ['--host', 'lab', 'remote', 'logout', 'lab'],
  ]) {
    const result = runJson(scene, args)
    expect(result.status, args.join(' ')).toBe(2)
  }
  const secretLogin = scene.run(['--config', scene.config, 'remote', 'login', 'https://user:secret-token@raw.example/'])
  expect(secretLogin.status).toBe(2)
  expect(secretLogin.stdout + secretLogin.stderr).not.toContain('secret-token')
  expect(scene.calls().slice(startRejects)).toEqual([])

  const startError = scene.calls().length
  const failedLogin = scene.run(['--config', scene.config, 'remote', 'login', 'lab'], { FIXTURE_LOGIN_ERROR: 'REMOTE_LOGIN_FAILED' })
  expect(failedLogin.status).toBe(4)
  expect(body(failedLogin)).toMatchObject({ kind: 'error', code: 'REMOTE_LOGIN_FAILED' })
  expect(failedLogin.stdout + failedLogin.stderr).not.toContain(scene.dshHome)
  const failedLogout = runJson(scene, ['remote', 'logout', 'lab'], { FIXTURE_LOGOUT_ERROR: 'REMOTE_CREDENTIALS_IO' })
  expect(failedLogout.status).toBe(4)
  expect(body(failedLogout)).toMatchObject({ kind: 'error', code: 'REMOTE_CREDENTIALS_IO' })
  expect(failedLogout.stdout + failedLogout.stderr).not.toContain(scene.dshHome)
  expect(scene.calls().slice(startError).filter(row => row.method === 'loginNativeRemote' || row.method === 'logoutNativeRemote')).toHaveLength(2)

  const authOnly = consumer({ remoteExports: ['login', 'logout'], localAttach: false })
  try {
    writeFileSync(authOnly.config, `profile = ${JSON.stringify(authOnly.profile)}\ndsh_home = ${JSON.stringify(authOnly.dshHome)}\ndsh_anchor = ${JSON.stringify(authOnly.anchor)}\n[hosts.lab]\nurl = "https://lab.example/"\n`)
    expect(authOnly.run(['--config', authOnly.config, 'remote', 'login', 'lab']).status).toBe(0)
    expect(runJson(authOnly, ['remote', 'logout', 'lab']).status).toBe(0)
    expect(methods(authOnly.calls()).filter(method => method.endsWith('NativeRemote'))).toEqual(['loginNativeRemote', 'logoutNativeRemote'])
    const localMissing = runJson(authOnly, ['host', 'status'])
    expect(localMissing.status).toBe(4)
    expect(body(localMissing)).toMatchObject({ kind: 'error', code: 'CTL_SDK_INCOMPATIBLE' })
  } finally {
    authOnly.close()
  }

  const noLogin = consumer({ remoteExports: ['attach', 'logout'] })
  try {
    writeFileSync(noLogin.config, `profile = ${JSON.stringify(noLogin.profile)}\ndsh_home = ${JSON.stringify(noLogin.dshHome)}\ndsh_anchor = ${JSON.stringify(noLogin.anchor)}\n[hosts.lab]\nurl = "https://lab.example/"\n`)
    const missing = noLogin.run(['--config', noLogin.config, 'remote', 'login', 'lab'])
    expect(missing.status).toBe(4)
    expect(body(missing)).toMatchObject({ kind: 'unsupported', code: 'CTL_SDK_CAPABILITY' })
    expect(noLogin.calls()).toEqual([])
  } finally {
    noLogin.close()
  }
  const noLogout = consumer({ remoteExports: ['attach', 'login'] })
  try {
    writeFileSync(noLogout.config, `profile = ${JSON.stringify(noLogout.profile)}\ndsh_home = ${JSON.stringify(noLogout.dshHome)}\ndsh_anchor = ${JSON.stringify(noLogout.anchor)}\n[hosts.lab]\nurl = "https://lab.example/"\n`)
    const missing = runJson(noLogout, ['remote', 'logout', 'lab'])
    expect(missing.status).toBe(4)
    expect(body(missing)).toMatchObject({ kind: 'unsupported', code: 'CTL_SDK_CAPABILITY' })
    expect(noLogout.calls()).toEqual([])
  } finally {
    noLogout.close()
  }
})

test('business routes never auto-login, remote login abort exits 130 and a committed receipt survives output failure', async () => {
  writeFileSync(scene.config, `profile = ${JSON.stringify(scene.profile)}\ndsh_home = ${JSON.stringify(scene.dshHome)}\ndsh_anchor = ${JSON.stringify(scene.anchor)}\n[hosts.lab]\nurl = "https://lab.example/"\n`)
  const missing = runJson(scene, ['--host', 'lab', 'host', 'status'], { FIXTURE_REMOTE_ATTACH_ERROR: 'REMOTE_CREDENTIAL_MISSING' })
  expect(missing.status).toBe(4)
  expect(methods(scene.calls())).toEqual(['attachRemote'])

  const start = scene.calls().length
  const child = scene.start(['--config', scene.config, 'remote', 'login', 'lab'], { FIXTURE_LOGIN: 'wait-abort' })
  try {
    await waitFor('login did not start', () => scene.calls().slice(start).some(row => row.method === 'loginNativeRemote'))
    scene.interrupt(child, 'SIGINT')
    const exited = await new Promise(resolve => child.once('close', (code, signal) => resolve({ code, signal })))
    expect(exited).toEqual({ code: 130, signal: null })
    const calls = scene.calls().slice(start)
    expect(calls.some(row => row.method === 'login.aborted')).toBe(true)
    expect(calls.some(row => row.method === 'exit.dshHome' && row.args[0] === null)).toBe(true)
    expect(calls.some(row => row.method === 'close')).toBe(false)
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
  }

  const receiptStart = scene.calls().length
  const receiptChild = scene.start(['--config', scene.config, 'remote', 'login', 'lab'], { FIXTURE_LOGIN: 'wait-input' })
  let stderr = ''
  receiptChild.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk })
  try {
    await waitFor('login receipt did not start', () => scene.calls().slice(receiptStart).some(row => row.method === 'loginNativeRemote'))
    receiptChild.stdout.destroy()
    receiptChild.stdin.end('release\n')
    const exited = await new Promise(resolve => receiptChild.once('close', (code, signal) => resolve({ code, signal })))
    expect(exited.signal).toBeNull()
    expect(exited.code).toBe(0)
    expect(stderr.split('\n').filter(line => line.startsWith('{')).map(JSON.parse)).toContainEqual({
      kind: 'committed', value: { kind: 'persisted', identity: { kind: 'remote', scopeId: 'scope', instanceId: 'instance', protocol: 'dsh-pi-tui/remote/2', dshVersion: '0.4.0-rc.1', bundleVersion: '0.8.0', buildId: 'fixture-build', hostPlatform: 'linux' } },
    })
  } finally {
    if (receiptChild.exitCode === null && receiptChild.signalCode === null) receiptChild.kill('SIGKILL')
  }
})

test('remote attach preserves interaction identity options, wait-any one root, file hostId/baseFile literals and attachment bytes', () => {
  writeFileSync(scene.config, `profile = ${JSON.stringify(scene.profile)}\ndsh_home = ${JSON.stringify(scene.dshHome)}\ndsh_anchor = ${JSON.stringify(scene.anchor)}\ndefault_host = "lab"\n[hosts.lab]\nurl = "https://lab.example/"\n`)
  const ref = { scopeId: 'scope', instanceId: 'instance', sessionId: 'one', kind: 'question', eventId: 'event-question', callId: 'call-question' }
  const answer = { answers: [{ id: 'q', selected: ['Proceed'] }] }
  const interaction = runJson(scene, ['interaction', 'answer', JSON.stringify(ref), JSON.stringify(answer), '--wait-ms', '100'])
  expect(interaction.status, interaction.stderr).toBe(0)
  const attachCall = scene.calls().find(row => row.method === 'attachRemote')
  expect(attachCall.args[4]).toEqual({ interactionMode: 'live-query', expectedScopeId: 'scope', expectedInstanceId: 'instance' })
  expect(scene.calls().some(row => row.method === 'attach')).toBe(false)

  const startWait = scene.calls().length
  const wait = runJson(scene, ['session', 'wait-any', 'one', 'two'])
  expect(wait.status, wait.stderr).toBe(0)
  expect(methods(scene.calls().slice(startWait))).toEqual(['attachRemote', 'waitSession', 'waitSession', 'close'])

  const startFiles = scene.calls().length
  const read = runJson(scene, ['file', 'read', 'one', '../host-only.bin', '--host-id', 'host-b', '--base-file', '/host/path/base.md', '--offset', '6', '--length', '4'])
  expect(read.status, read.stderr).toBe(0)
  expect(scene.calls().slice(startFiles).find(row => row.method === 'readFile').args).toEqual([
    'one', { path: '../host-only.bin', hostId: 'host-b', baseFile: '/host/path/base.md', range: { offset: 6, length: 4 } }, true,
  ])
  const listed = runJson(scene, ['file', 'list', 'one', '/host/project', '--host-id', 'host-b'])
  expect(listed.status).toBe(0)
  expect(scene.calls().filter(row => row.method === 'listFiles').at(-1).args).toEqual(['one', { path: '/host/project', hostId: 'host-b' }, true])
  const refused = runJson(scene, ['file', 'list', 'one', '/host/project'], { FIXTURE_FILE_LIST: 'rejected' })
  expect(refused.status).toBe(1)
  expect(body(refused)).toMatchObject({ kind: 'rejected', code: 'workspace/path-outside' })

  const attachmentRef = { attachmentId: 'official-ref', mediaType: 'image/png', bytes: 4, width: 1, height: 1 }
  const attachment = runJson(scene, ['attachment', 'read', 'one', JSON.stringify(attachmentRef)])
  expect(attachment.status).toBe(0)
  expect(scene.calls().filter(row => row.method === 'readAttachment').at(-1).args).toEqual(['one', attachmentRef, true])
  const localFile = join(scene.root, 'payload.bin')
  writeFileSync(localFile, Buffer.from([0, 255, 10]))
  const sent = runJson(scene, ['session', 'send', 'one', 'literal', '--attachment', JSON.stringify({ type: 'file', path: localFile })])
  expect(sent.status, sent.stderr).toBe(0)
  expect(scene.calls().filter(row => row.method === 'prompt').at(-1).args[0]).toEqual([
    { type: 'text', text: 'literal' }, { type: 'file', name: 'payload.bin', bytes: [0, 255, 10] },
  ])
  expect(scene.calls().some(row => row.method === 'attach')).toBe(false)
})

test('Remote Host platform decides path classes after authenticated selection and before mutation', () => {
  writeFileSync(scene.config, `profile = ${JSON.stringify(scene.profile)}\ndsh_home = ${JSON.stringify(scene.dshHome)}\ndsh_anchor = ${JSON.stringify(scene.anchor)}\ndefault_host = "lab"\n[hosts.lab]\nurl = "https://lab.example/"\n`)
  const timing = JSON.stringify({ kind: 'after', after_seconds: 60 })
  const valid = runJson(scene, ['session', 'create', '--cwd', '/host/a/../b', '--id', 'requested'])
  expect(valid.status, valid.stderr).toBe(0)
  expect(methods(scene.calls())).toEqual(['attachRemote', 'createWorkspace', 'createSession', 'close'])
  const created = runJson(scene, ['workspace', 'create', '/host/new'])
  expect(created.status, created.stderr).toBe(0)
  expect(scene.calls().filter(row => row.method === 'createWorkspace').at(-1).args).toEqual(['/host/new'])
  const listed = runJson(scene, ['workspace', 'list', '--path', '/host/project'])
  expect(listed.status).toBe(0)

  for (const [args, mutation] of [
    [['session', 'create', '--cwd', 'relative'], 'createSession'],
    [['workspace', 'create', 'relative'], 'createWorkspace'],
    [['workspace', 'list', '--path', 'relative'], 'listWorkspaces'],
    [['schedule', 'create', '--title', 'T', '--prompt', 'P', '--timing', timing, '--target', JSON.stringify({ kind: 'new', create: { cwd: 'relative' } })], 'createSchedule'],
    [['schedule', 'edit', 'sched-1', '--target', JSON.stringify({ kind: 'new_once', create: { cwd: 'relative' } })], 'editSchedule'],
  ]) {
    const start = scene.calls().length
    const result = runJson(scene, args)
    expect(result.status, args.join(' ')).toBe(2)
    expect(body(result)).toMatchObject({ kind: 'error', code: 'CTL_INVALID_INPUT' })
    const calls = scene.calls().slice(start)
    expect(methods(calls)).toEqual(['attachRemote', 'close'])
    expect(calls.some(row => row.method === mutation)).toBe(false)
  }

  const win = remoteScene()
  try {
    writeFileSync(win.config, `profile = ${JSON.stringify(win.profile)}\ndsh_home = ${JSON.stringify(win.dshHome)}\ndsh_anchor = ${JSON.stringify(win.anchor)}\ndefault_host = "lab"\n[hosts.lab]\nurl = "https://lab.example/"\n`)
    const env = { FIXTURE_HOST_PLATFORM: 'win32' }
    const winCreate = runJson(win, ['session', 'create', '--cwd', 'C:\\work\\a\\..\\b'], env)
    expect(winCreate.status, winCreate.stderr).toBe(0)
    expect(win.calls().filter(row => row.method === 'createWorkspace').at(-1).args).toEqual(['C:\\work\\a\\..\\b'])
    expect(runJson(win, ['workspace', 'create', '\\\\server\\share\\dir'], env).status).toBe(0)
    const winSchedule = runJson(win, ['schedule', 'create', '--title', 'T', '--prompt', 'P', '--timing', timing, '--target', JSON.stringify({ kind: 'new', create: { cwd: '\\rooted' } })], env)
    expect(winSchedule.status, winSchedule.stderr).toBe(0)
    expect(win.calls().filter(row => row.method === 'createSchedule').at(-1).args[0].target).toEqual({ kind: 'new', create: { cwd: '\\rooted' } })
    for (const path of ['\\rooted', '/rooted', 'relative']) {
      const start = win.calls().length
      const result = runJson(win, ['workspace', 'create', path], env)
      expect(result.status, path).toBe(2)
      expect(methods(win.calls().slice(start))).toEqual(['attachRemote', 'close'])
    }
  } finally {
    win.close()
  }
})

test('Remote Hosts route workspace env, queue resume and content search options with Host-platform path rules', () => {
  writeBase(scene, '[hosts.lab]\nurl = "https://lab.example/"\n')
  const resources = paths => paths.map(path => ({ kind: 'dir', path }))
  const startUpdate = scene.calls().length
  const updated = runJson(scene, ['--host', 'lab', 'workspace', 'env', 'update', 'env-ws', '/host/a', '/host/b'])
  expect(updated.status, updated.stdout + updated.stderr).toBe(0)
  expect(body(updated)).toEqual({ kind: 'committed', value: {
    environmentId: 'env-ws', resources: resources(['/host/a', '/host/b']),
  } })
  expect(methods(scene.calls().slice(startUpdate))).toEqual(['attachRemote', 'updateWorkspaceEnvironment', 'close'])
  expect(scene.calls().slice(startUpdate).find(row => row.method === 'updateWorkspaceEnvironment').args)
    .toEqual(['env-ws', resources(['/host/a', '/host/b'])])
  const startInvalid = scene.calls().length
  const invalid = runJson(scene, ['--host', 'lab', 'workspace', 'env', 'update', 'env-ws', '/host/a', 'relative'])
  expect(invalid.status, invalid.stdout + invalid.stderr).toBe(2)
  expect(body(invalid)).toMatchObject({ kind: 'error', code: 'CTL_INVALID_INPUT' })
  expect(methods(scene.calls().slice(startInvalid))).toEqual(['attachRemote', 'close'])
  expect(scene.calls().slice(startInvalid).some(row => row.method === 'updateWorkspaceEnvironment')).toBe(false)
  expect(scene.calls().some(row => row.method === 'attach')).toBe(false)

  const startCheck = scene.calls().length
  const checked = runJson(scene, ['--host', 'lab', 'workspace', 'env', 'check', '.'])
  expect(checked.status, checked.stdout + checked.stderr).toBe(0)
  expect(body(checked)).toEqual({ kind: 'ok', value: { unavailable: [{ kind: 'dir', path: '.' }] } })
  expect(methods(scene.calls().slice(startCheck))).toEqual(['attachRemote', 'checkWorkspaceEnvironmentResources', 'close'])
  expect(scene.calls().slice(startCheck).find(row => row.method === 'checkWorkspaceEnvironmentResources').args)
    .toEqual([[{ kind: 'dir', path: '.' }], true])
  expect(scene.calls().some(row => row.method === 'attach')).toBe(false)

  const startResume = scene.calls().length
  const resumed = runJson(scene, ['--host', 'lab', 'queue', 'resume', 'one'])
  expect(resumed.status, resumed.stdout + resumed.stderr).toBe(0)
  expect(body(resumed)).toEqual({ kind: 'accepted' })
  expect(methods(scene.calls().slice(startResume)))
    .toEqual(['attachRemote', 'listWorkspaces', 'openSession', 'resumeQueue', 'session.close', 'close'])
  expect(scene.calls().some(row => row.method === 'attach')).toBe(false)

  const startSearch = scene.calls().length
  const searched = runJson(scene, ['--host', 'lab', 'session', 'search', 'needle', '--content', '--archived', 'only', '--seen', 's1', '--continuation'])
  expect(searched.status, searched.stdout + searched.stderr).toBe(0)
  expect(body(searched).value).toMatchObject({ available: true, complete: true })
  expect(methods(scene.calls().slice(startSearch))).toEqual(['attachRemote', 'searchSessions', 'close'])
  expect(scene.calls().slice(startSearch).find(row => row.method === 'searchSessions').args)
    .toEqual(['needle', { archived: 'only', seen: ['s1'], continuation: true }, true])
  expect(scene.calls().some(row => row.method === 'attach')).toBe(false)

  const win = remoteScene()
  try {
    writeBase(win, '[hosts.lab]\nurl = "https://lab.example/"\n')
    const env = { FIXTURE_HOST_PLATFORM: 'win32' }
    for (const path of ['C:\\work\\a', '\\\\server\\share\\b']) {
      const start = win.calls().length
      const result = runJson(win, ['--host', 'lab', 'workspace', 'env', 'update', 'env-ws', path], env)
      expect(result.status, result.stdout + result.stderr).toBe(0)
      expect(win.calls().slice(start).find(row => row.method === 'updateWorkspaceEnvironment').args)
        .toEqual(['env-ws', resources([path])])
    }
    for (const path of ['\\rooted', '/rooted', 'relative']) {
      const start = win.calls().length
      const result = runJson(win, ['--host', 'lab', 'workspace', 'env', 'update', 'env-ws', path], env)
      expect(result.status, path).toBe(2)
      expect(body(result)).toMatchObject({ kind: 'error', code: 'CTL_INVALID_INPUT' })
      expect(methods(win.calls().slice(start))).toEqual(['attachRemote', 'close'])
      expect(win.calls().slice(start).some(row => row.method === 'updateWorkspaceEnvironment')).toBe(false)
    }
    expect(win.calls().some(row => row.method === 'attach')).toBe(false)
  } finally {
    win.close()
  }
})

test('remote pending and late attaches close once, restore DSH_HOME and preserve interrupted exit', async () => {
  writeFileSync(scene.config, `profile = ${JSON.stringify(scene.profile)}\ndsh_home = ${JSON.stringify(scene.dshHome)}\ndsh_anchor = ${JSON.stringify(scene.anchor)}\n[hosts.lab]\nurl = "https://lab.example/"\n`)
  const start = scene.calls().length
  const child = scene.start(['--config', scene.config, '--host', 'lab', 'host', 'status'], { FIXTURE_ATTACH: 'late-success' })
  try {
    await waitFor('late remote attach did not wait', () => scene.calls().slice(start).some(row => row.method === 'attach.waiting'))
    scene.interrupt(child, 'SIGINT')
    const exited = await new Promise(resolve => child.once('close', (code, signal) => resolve({ code, signal })))
    expect(exited).toEqual({ code: 130, signal: null })
    const calls = scene.calls().slice(start)
    expect(methods(calls).filter(method => method === 'close')).toHaveLength(1)
    expect(calls.some(row => row.method === 'exit.dshHome' && row.args[0] === null)).toBe(true)
    expect(calls.some(row => row.method === 'attach')).toBe(false)
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
  }
})

test('client-local routes reject explicit --host and ignore a stored default or dangling default', () => {
  writeBase(scene, 'default_host = "dangling"\n')
  for (const args of [
    ['config', 'get', 'profile'],
    ['config', 'get', 'default_host'],
    ['config', 'get', 'hosts'],
    ['skills', 'show', '--files'],
  ]) {
    const result = runJson(scene, args)
    expect(result.status, args.join(' ')).toBe(0)
  }
  const completion = scene.run(['--config', scene.config, 'completion', 'bash'])
  expect(completion.status, completion.stderr).toBe(0)
  const complete = scene.run(['--config', scene.config, '__complete', '--', 'bash', 'se'])
  expect(complete.status).toBe(0)
  expect(complete.stdout).toContain('session')
  const skill = scene.run(['--config', scene.config, '--json', 'skills'])
  expect(skill.status, skill.stderr).toBe(0)
  for (const args of [
    ['config', 'get', 'profile'],
    ['config', 'profiles'],
    ['config', 'path'],
    ['completion', 'bash'],
    ['skills', 'show', '--files'],
    ['doctor', '--online'],
    ['install', '--check'],
    ['upgrade', '--check'],
  ]) {
    const result = runJson(scene, ['--host', 'local', ...args])
    expect(result.status, args.join(' ')).toBe(2)
    expect(result.stdout + result.stderr).toMatch(/--host/)
  }
  const completeHost = scene.run(['--config', scene.config, '--host', 'local', '__complete', '--', 'bash', 'se'])
  expect(completeHost.status).toBe(2)
  expect(methods(scene.calls()).filter(method => ['attach', 'attachRemote', 'loginNativeRemote', 'logoutNativeRemote'].includes(method))).toEqual([])
})

test('configuration edits reload the latest scalar and Host map after an asynchronous installer wait', async () => {
  const installScene = consumer({ remoteExports: ['attach'] })
  const metadata = {
    pack: {
      'dist-tags': { latest: '0.5.9' },
      versions: { '0.5.9': { name: '@xmoon76/dsh-pi-tui', version: '0.5.9', dist: { tarball: 'https://registry.npmjs.org/@xmoon76/dsh-pi-tui/-/0.5.9.tgz' }, engines: { node: '>=24.9.0', dsh: '>=0.2.2-rc.3' } } },
    },
    matrix: {
      current: { since: '0.5.9', upgradeDsh: '0.2.2-rc.5' },
      matrix: [{ dshFrom: '0.2.2-rc.3', tui: '0.5.9', versions: ['0.2.2-rc.3', '0.2.2-rc.5'] }],
    },
  }
  const trace = join(installScene.root, 'installer.jsonl')
  const gate = join(installScene.root, 'installer-gate')
  writeFileSync(join(dirname(installScene.anchor), 'bin.js'), `#!/usr/bin/env node
import { appendFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
const args = process.argv.slice(2)
appendFileSync(${JSON.stringify(trace)}, JSON.stringify(args) + '\\n')
while (!existsSync(${JSON.stringify(gate)})) await delay(10)
const dir = join(process.env.DSH_HOME, 'profiles', args[2])
const version = args[5].split('@').at(-1)
const pkg = join(dir, 'node_modules', '@xmoon76', 'dsh-pi-tui')
mkdirSync(pkg, { recursive: true })
writeFileSync(join(dir, 'package.json'), JSON.stringify({ dependencies: { '@xmoon76/dsh-pi-tui': version }, dsh: { profile: { bundles: ['@xmoon76/dsh-pi-tui'] } } }))
writeFileSync(join(pkg, 'package.json'), JSON.stringify({ name: '@xmoon76/dsh-pi-tui', version }))
`, { mode: 0o755 })
  const configPath = join(installScene.root, 'long-await.toml')
  writeFileSync(configPath, `dsh_home = ${JSON.stringify(installScene.dshHome)}\ndsh_anchor = ${JSON.stringify(installScene.anchor)}\n[hosts.lab]\nurl = "https://lab.example/"\n`)
  const savedFetch = globalThis.fetch
  globalThis.fetch = async url => {
    const path = new URL(url).pathname
    if (path.endsWith('/' + encodeURIComponent('@xmoon76/dsh-pi-tui'))) return Response.json(metadata.pack)
    if (path.endsWith('/v0.5.9/src/dsh-compat-matrix.json')) return Response.json(metadata.matrix)
    throw Error('Unexpected URL ' + url)
  }
  try {
    const installedManifest = join(installScene.profileDir, 'node_modules', '@xmoon76', 'dsh-pi-tui', 'package.json')
    writeFileSync(installedManifest, JSON.stringify({ ...JSON.parse(readFileSync(installedManifest, 'utf8')), version: '0.5.5' }))
    const config = loadConfig({ config: configPath }, {})
    const installing = smartInstall(config, { check: false, upgrade: false, human: true, extra: [], yes: true }, new AbortController().signal)
    await waitFor('installer did not start', () => existsSync(trace))
    let storedHome = ''
    for (const args of [
      ['config', 'set', 'hosts.other.url', 'https://other.example/'],
      ['config', 'set', 'default_host', 'other'],
      ['config', 'set', 'dsh_home', '/concurrent/home'],
    ]) {
      const edit = installScene.run(['--config', configPath, '--json', ...args])
      expect(edit.status, edit.stderr + edit.stdout).toBe(0)
      if (args[2] === 'dsh_home') storedHome = body(edit).value.stored
    }
    writeFileSync(gate, 'release')
    const result = await installing
    expect(result.kind, JSON.stringify(result)).toBe('ok')
    const saved = readFileSync(configPath, 'utf8')
    expect(saved).toContain(`profile = "${installScene.profile}"`)
    expect(saved).toContain('dsh_home = ' + JSON.stringify(storedHome))
    expect(saved).toContain('default_host = "other"')
    expect(saved).toContain('[hosts.lab]')
    expect(saved).toContain('[hosts.other]')
    expect(saved).toContain('url = "https://other.example/"')
  } finally {
    globalThis.fetch = savedFetch
    installScene.close()
  }
})
