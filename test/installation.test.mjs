import { afterEach, beforeEach, expect, test } from 'vitest'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { consumer } from './support/consumer.mjs'
import { formatResult } from '../dist/output.js'
import { smartInstall } from '../dist/install.js'

const name = '@xmoon76/dsh-pi-tui'
const old = '0.2.1-rc.5', current = '0.2.2-rc.5'
const release = version => ({
  name, version, dist: { tarball: 'https://registry.npmjs.org/' + name + '/-/' + version + '.tgz' },
  engines: { node: '>=24.9.0', dsh: version === '0.5.5' ? '>=0.2.1-rc.2' : '>=0.2.2-rc.3' },
})

test('historical release line uses the highest eligible version; prerelease tags require an explicit selection', () => {
  const data = JSON.parse(readFileSync(metadata, 'utf8'))
  data.matrix.matrix[0].tui = '0.5'
  data.pack.versions['0.5.6'] = { ...release('0.5.6'), engines: { node: '>=99.0.0', dsh: '>=0.2.1-rc.2' } }
  data.pack.versions['0.6.0-rc.1'] = release('0.6.0-rc.1')
  data.pack['dist-tags'].next = '0.6.0-rc.1'
  data.nextMatrix = { current: { since: '0.6.0-rc.1', upgradeDsh: current }, matrix: [{ dshFrom: current, tui: '0.6.0-rc.1', versions: [current] }] }
  writeFileSync(metadata, JSON.stringify(data))
  runtime(old)
  expect(body(run(['--json', 'install', '--check'])).value.target).toBe('0.5.5')
  runtime(current)
  expect(body(run(['--json', 'install', '--check'])).value.target).toBe('0.5.9')
  expect(body(run(['--json', 'install', 'next', '--check'])).value.target).toBe('0.6.0-rc.1')
  expect(installerCalls()).toEqual([])
})
const rows = [
  { dshFrom: old, tui: '0.5.5', versions: [old] },
  { dshFrom: '0.2.2-rc.2', versions: ['0.2.2-rc.2'] },
  { dshFrom: '0.2.2-rc.3', tui: '0.5.9', versions: ['0.2.2-rc.3', current] },
]
let scene, preload, trace, metadata, env
beforeEach(() => {
  scene = consumer()
  trace = join(scene.root, 'installer.jsonl')
  preload = join(scene.root, 'fetch.mjs')
  metadata = join(scene.root, 'metadata.json')
  writeFileSync(metadata, JSON.stringify({
    pack: { 'dist-tags': { latest: '0.5.9' }, versions: Object.fromEntries(['0.5.5', '0.5.9'].map(v => [v, release(v)])) },
    matrix: { current: { since: '0.5.9', upgradeDsh: current }, matrix: rows },
  }))
  // Substitute only external HTTP responses, not the resolver or command.
  writeFileSync(preload, `
import {appendFileSync, readFileSync} from 'node:fs'
const data = JSON.parse(readFileSync(${JSON.stringify(metadata)}, 'utf8'))
globalThis.fetch = async url => {
  if (process.env.FIXTURE_FETCH_LOG) appendFileSync(process.env.FIXTURE_FETCH_LOG, JSON.stringify(String(url)) + '\\n')
  if (process.env.FIXTURE_NETWORK === 'failed') throw new Error('network unavailable')
  const path = new URL(url).pathname
  if (path.endsWith('/' + encodeURIComponent('@xmoon76/dsh-pi-tui'))) return Response.json(data.pack)
  if (path.endsWith('/v0.5.9/src/dsh-compat-matrix.json')) return Response.json(data.matrix)
  if (path.endsWith('/next-v0.6.0-rc.1/src/dsh-compat-matrix.json')) return Response.json(data.nextMatrix)
  if (path.endsWith('/v0.5.5/src/dsh-compat-matrix.json')) return new Response('', {status: 404})
  throw Error('Unexpected URL ' + url)
}
`)
  // Substitute the external installer with observable manifest readback.
  writeFileSync(join(dirname(scene.anchor), 'bin.js'), `
import {appendFileSync, mkdirSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'
const args = process.argv.slice(2)
appendFileSync(${JSON.stringify(trace)}, JSON.stringify(args)+'\\n')
process.stderr.write('Installer dispatched\\n')
if (process.env.FIXTURE_INSTALL === 'failed') process.exit(7)
const dir = join(process.env.DSH_HOME, 'profiles', args[2])
const version = args[5].split('@').at(-1)
const pkg = join(dir,'node_modules','@xmoon76','dsh-pi-tui')
mkdirSync(pkg,{recursive:true})
writeFileSync(join(dir,'package.json'), JSON.stringify({dependencies:{'${name}':version},dsh:{profile:{bundles:['${name}']}}}))
writeFileSync(join(pkg,'package.json'), JSON.stringify({name:'${name}',version:process.env.FIXTURE_INSTALL==='wrong'?'0.0.1':version}))
`)
  env = { NODE_OPTIONS: '--import=' + pathToFileURL(preload).href }
})
afterEach(() => scene.close())
const body = result => JSON.parse(result.stdout)
const run = (args, extra = {}) => scene.run(['--config', scene.config, ...args], { ...env, ...extra })
function runtime(version) {
  const pkg = JSON.parse(readFileSync(scene.anchor, 'utf8'))
  writeFileSync(scene.anchor, JSON.stringify({ ...pkg, version }))
}
function installerCalls() {
  return existsSync(trace) ? readFileSync(trace, 'utf8').trim().split('\n').map(JSON.parse) : []
}

test('online check resolves a published compatible version without attaching or modifying configuration', () => {
  const before = readFileSync(scene.config, 'utf8')
  for (const args of [['upgrade', '--check'], ['doctor', '--online']]) {
    const result = run(['--json', ...args])
    expect(result.status, result.stdout + result.stderr).toBe(0)
    expect(body(result).value).toMatchObject({ target: '0.5.9', compatible: true, nativeCompatibility: 'not-verified', installed: '1.0.0', downgrade: true })
    const guidance = body(result).value.guidance.join('\n')
    expect(guidance).toMatch(/DSH runtime or Host protocol.*predates the root-owned runtime.*back up.*stop.*update.*start/)
    expect(guidance).toMatch(/root-owned Host.*same DSH runtime.*wire protocol.*daemon restart/)
  }
  expect(readFileSync(scene.config, 'utf8')).toBe(before)
  expect(installerCalls()).toEqual([])
  expect(scene.calls()).toEqual([])
})

test('a downgrade reports actual installed and target versions and risk, and requires an explicit target', () => {
  const warning = /Downgrade from PiTUI 1\.0\.0 to 0\.5\.9:.*(?:data|protocol).*Back up/
  const before = readFileSync(scene.config, 'utf8')
  const checked = run(['--json', 'upgrade', '0.5.9', '--check'])
  expect(checked.status, checked.stderr).toBe(0)
  expect(body(checked).value).toMatchObject({ installed: '1.0.0', target: '0.5.9', downgrade: true })
  expect(body(checked).value.guidance.join('\n')).toMatch(warning)
  expect(formatResult(body(checked), false)).toMatch(warning)
  const refused = run(['upgrade'])
  expect(refused.status).toBe(1)
  expect(body(refused).code).toBe('CTL_DOWNGRADE_REQUIRES_VERSION')
  expect(installerCalls()).toEqual([])
  expect(readFileSync(scene.config, 'utf8')).toBe(before)
  const applied = run(['upgrade', '0.5.9'])
  expect(applied.status, applied.stdout + applied.stderr).toBe(0)
  expect(applied.stderr).toMatch(warning)
  expect(applied.stderr.indexOf('Installer dispatched')).toBeGreaterThan(applied.stderr.search(warning))
  expect(body(applied).value).toMatchObject({ installed: '0.5.9', target: '0.5.9', changed: true })
  expect(installerCalls()).toEqual([[
    'plugin', '--profile', scene.profile, '--', 'add', name + '@0.5.9', '--save-exact',
    '--registry=https://registry.npmjs.org/', '--config.@xmoon76:registry=https://registry.npmjs.org/',
  ]])
  expect(scene.calls()).toEqual([])
})

test('older DSH gets the published historical pairing and upgrade advice, but not an implicit install', () => {
  runtime(old)
  const log = join(scene.root, 'fetch.log')
  const result = run(['--json', 'install', '--check'], { FIXTURE_FETCH_LOG: log })
  expect(result.status).toBe(0)
  expect(body(result).value).toMatchObject({ target: '0.5.5', historical: true, upgradeDshRecommended: true, recommendedDsh: current })
  expect(body(result).value.guidance.join('\n')).toContain('DSH ' + current)
  const urls = readFileSync(log, 'utf8').trim().split('\n').map(JSON.parse)
  expect(urls.some(url => url.includes('@deepseek-ai/dsh'))).toBe(false)
  const rejected = run(['--profile', 'new', 'install'])
  expect(rejected.status).toBe(1)
  expect(body(rejected).code).toBe('CTL_HISTORICAL_REQUIRES_VERSION')
  const explicit = run(['--json', 'install', '0.5.5', '--check'])
  expect(explicit.status).toBe(0)
  expect(body(explicit).value.target).toBe('0.5.5')
  expect(installerCalls()).toEqual([])
})

test('unsupported or unlisted DSH, wrong requested version, and failed metadata never dispatch installation', () => {
  const data = JSON.parse(readFileSync(metadata, 'utf8'))
  data.matrix.current.dshBefore = '0.3.0-0'
  writeFileSync(metadata, JSON.stringify(data))
  for (const dsh of ['0.2.2-rc.2', '0.3.0-rc.1']) {
    runtime(dsh)
    const result = run(['--json', 'upgrade', '--check'])
    expect(result.status).toBe(1)
    expect(body(result).value).toMatchObject({ compatible: false, target: null })
    expect(body(result).value.rollbackCommand).toBeUndefined()
    expect(result.stdout + result.stderr).not.toContain('--force')
    if (dsh === '0.2.2-rc.2') expect(body(result).value.guidance.join('\n')).toMatch(/recommended.*original installation manager/)
  }
  runtime(current)
  expect(run(['--json', 'install', '0.5.5', '--check']).status).toBe(1)
  expect(run(['--json', 'install', '--check'], { FIXTURE_NETWORK: 'failed' }).status).toBe(4)
  expect(run(['install', '--', '--force']).status).toBe(2)
  expect(run(['--json', 'install']).status).toBe(2)
  expect(installerCalls()).toEqual([])
})

test('installation dispatches one exact version and reads it back; same version upgrade is a no-op', () => {
  const result = run(['--profile', 'new', 'install', '--', '--no-progress'])
  expect(result.status, result.stdout + result.stderr).toBe(0)
  expect(body(result).value).toMatchObject({ installed: '0.5.9', changed: true, enabled: true })
  expect(result.stderr).toMatch(/back up.*stop.*update.*start/)
  expect(result.stderr).toMatch(/same DSH runtime.*daemon restart/)
  expect(result.stderr).not.toMatch(/Downgrade from PiTUI/)
  expect(installerCalls()).toEqual([[
    'plugin', '--profile', 'new', '--', 'add', name + '@0.5.9', '--save-exact',
    '--registry=https://registry.npmjs.org/', '--config.@xmoon76:registry=https://registry.npmjs.org/', '--no-progress',
  ]])
  expect(run(['--profile', 'new', 'upgrade']).status).toBe(0)
  expect(installerCalls()).toHaveLength(1)
  expect(scene.calls()).toEqual([])
})

test('failed installation and successful exit with incorrect readback are not success', () => {
  const failed = run(['--profile', 'new', 'install'], { FIXTURE_INSTALL: 'failed' })
  expect(failed.status).toBe(1)
  expect(body(failed).code).toBe('CTL_INSTALL_FAILED')
  const wrong = run(['--profile', 'new', 'install'], { FIXTURE_INSTALL: 'wrong' })
  expect(wrong.status).toBe(3)
  expect(body(wrong)).toMatchObject({ kind: 'accepted-unverified', value: { observed: { version: '0.0.1' } } })
  expect(scene.calls()).toEqual([])
})

test('a matrix match cannot override a mismatched DSH peer or Node engine', () => {
  const data = JSON.parse(readFileSync(metadata, 'utf8'))
  data.pack.versions['0.5.9'].peerDependencies = { '@deepseek-ai/dsh-agent': '>=0.2.2-rc.3' }
  data.pack.versions['0.5.9'].engines.node = '>=99.0.0'
  writeFileSync(metadata, JSON.stringify(data))
  const result = run(['--json', 'upgrade', '--check'])
  expect(result.status).toBe(1)
  expect(body(result).value.problems).toEqual(expect.arrayContaining([expect.stringContaining('Node'), expect.stringContaining('Required DSH peer')]))
  expect(installerCalls()).toEqual([])
})

test('prerelease DSH peer ranges are evaluated with prereleases', () => {
  const data = JSON.parse(readFileSync(metadata, 'utf8'))
  data.pack.versions['0.5.9'].peerDependencies = { '@deepseek-ai/dsh-agent': '>=0.2.2-rc.3' }
  data.matrix.matrix.at(-1).versions.push('0.3.0-rc.3')
  writeFileSync(metadata, JSON.stringify(data))
  const peer = join(dirname(dirname(scene.anchor)), 'dsh-agent')
  mkdirSync(peer, { recursive: true })
  writeFileSync(join(peer, 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh-agent', version: '0.3.0-rc.3' }))
  runtime('0.3.0-rc.3')
  const result = run(['--json', 'upgrade', '--check'])
  expect(result.status, result.stdout + result.stderr).toBe(0)
  expect(body(result).value).toMatchObject({ target: '0.5.9', compatible: true, problems: [] })
})

test('manifestProblems distinguishes missing optional peers from corrupt peer metadata', () => {
  const data = JSON.parse(readFileSync(metadata, 'utf8'))
  data.pack.versions['0.5.9'].peerDependencies = { '@deepseek-ai/dsh-agent': '>=0.2.2-rc.3' }
  data.pack.versions['0.5.9'].peerDependenciesMeta = { '@deepseek-ai/dsh-agent': { optional: true } }
  writeFileSync(metadata, JSON.stringify(data))
  const missingOptional = run(['--json', 'upgrade', '--check'])
  expect(missingOptional.status, missingOptional.stdout + missingOptional.stderr).toBe(0)
  expect(body(missingOptional).value).toMatchObject({ target: '0.5.9', compatible: true, problems: [] })

  const peer = join(dirname(dirname(scene.anchor)), 'dsh-agent')
  mkdirSync(peer, { recursive: true })
  writeFileSync(join(peer, 'package.json'), '{broken')
  const corrupt = run(['--json', 'upgrade', '--check'])
  expect(corrupt.status, corrupt.stdout + corrupt.stderr).toBe(1)
  expect(body(corrupt).value.compatible).toBe(false)
  expect(body(corrupt).value.problems).toEqual(expect.arrayContaining([
    expect.stringMatching(/DSH peer @deepseek-ai\/dsh-agent could not be read/),
  ]))

  delete data.pack.versions['0.5.9'].peerDependenciesMeta
  writeFileSync(metadata, JSON.stringify(data))
  rmSync(peer, { recursive: true, force: true })
  const missingRequired = run(['--json', 'upgrade', '--check'])
  expect(missingRequired.status).toBe(1)
  expect(body(missingRequired).value.problems).toEqual(expect.arrayContaining([
    expect.stringMatching(/Required DSH peer unavailable: @deepseek-ai\/dsh-agent/),
  ]))
})

test('manifestProblems reports restrictive peer exports instead of treating them as missing', () => {
  const data = JSON.parse(readFileSync(metadata, 'utf8'))
  data.pack.versions['0.5.9'].peerDependencies = { '@deepseek-ai/dsh-agent': '>=0.2.2-rc.3' }
  data.pack.versions['0.5.9'].peerDependenciesMeta = { '@deepseek-ai/dsh-agent': { optional: true } }
  const peer = join(dirname(dirname(scene.anchor)), 'dsh-agent')
  mkdirSync(peer, { recursive: true })
  writeFileSync(join(peer, 'package.json'), JSON.stringify({
    name: '@deepseek-ai/dsh-agent', version: '0.2.2-rc.5', exports: { '.': './index.mjs' },
  }))
  writeFileSync(metadata, JSON.stringify(data))
  for (const required of [false, true]) {
    if (required) {
      delete data.pack.versions['0.5.9'].peerDependenciesMeta
      writeFileSync(metadata, JSON.stringify(data))
    }
    const result = run(['--json', 'upgrade', '--check'])
    expect(result.status, result.stdout + result.stderr).toBe(1)
    expect(body(result).value.compatible).toBe(false)
    expect(body(result).value.problems).toEqual(expect.arrayContaining([
      expect.stringMatching(/DSH peer @deepseek-ai\/dsh-agent could not be read \(ERR_PACKAGE_PATH_NOT_EXPORTED\)/),
    ]))
  }
})

test('smartInstall rejects --force with --check before selecting a Profile or network IO', async () => {
  await expect(smartInstall({ configPath: scene.config, stored: {}, sources: {} }, {
    check: true, force: true, upgrade: false, human: false, extra: [],
  }, new AbortController().signal)).rejects.toMatchObject({
    code: 'CTL_INVALID_INPUT', message: '--force cannot be used with --check.',
  })
  expect(installerCalls()).toEqual([])
})

test('registry and matrix overrides prefer CLI over environment, allow CDN tarballs and forward the normalized registry', () => {
  const data = JSON.parse(readFileSync(metadata, 'utf8'))
  data.pack.versions['0.5.9'].dist.tarball = 'https://cdn.example/dsh-pi-tui-0.5.9.tgz'
  writeFileSync(metadata, JSON.stringify(data))
  const log = join(scene.root, 'fetch.log')
  const cli = run(['--json', 'upgrade', '--check', '--registry', 'https://mirror.example/npm', '--compat-matrix-root', 'https://matrix.example'],
    { FIXTURE_FETCH_LOG: log, DSH_PI_CTL_REGISTRY: 'https://env.example/', DSH_PI_CTL_COMPAT_MATRIX_ROOT: 'https://env-matrix.example/' })
  expect(cli.status, cli.stdout + cli.stderr).toBe(0)
  expect(body(cli).value).toMatchObject({ target: '0.5.9', compatible: true })
  expect(readFileSync(log, 'utf8').trim().split('\n').map(JSON.parse)).toEqual([
    'https://mirror.example/npm/%40xmoon76%2Fdsh-pi-tui',
    'https://matrix.example/v0.5.9/src/dsh-compat-matrix.json',
  ])
  writeFileSync(log, '')
  const env = run(['--json', 'upgrade', '--check'],
    { FIXTURE_FETCH_LOG: log, DSH_PI_CTL_REGISTRY: 'https://env.example/', DSH_PI_CTL_COMPAT_MATRIX_ROOT: 'https://env-matrix.example' })
  expect(env.status, env.stdout + env.stderr).toBe(0)
  expect(readFileSync(log, 'utf8').trim().split('\n').map(JSON.parse)).toEqual([
    'https://env.example/%40xmoon76%2Fdsh-pi-tui',
    'https://env-matrix.example/v0.5.9/src/dsh-compat-matrix.json',
  ])
  const installed = run(['--profile', 'new', 'install', '--registry', 'https://mirror.example/npm', '--compat-matrix-root', 'https://matrix.example'],
    { FIXTURE_FETCH_LOG: log })
  expect(installed.status, installed.stdout + installed.stderr).toBe(0)
  expect(installerCalls().at(-1)).toEqual([
    'plugin', '--profile', 'new', '--', 'add', name + '@0.5.9', '--save-exact',
    '--registry=https://mirror.example/npm/', '--config.@xmoon76:registry=https://mirror.example/npm/',
  ])
})

test('invalid source overrides fail before any network request', () => {
  const log = join(scene.root, 'fetch.log')
  for (const [args, extra] of [
    [['install', '--check', '--registry', 'file:///tmp'], {}],
    [['install', '--check', '--compat-matrix-root', 'ftp://matrix.example/'], {}],
    [['doctor', '--online', '--registry', ' '], {}],
    [['upgrade', '--check', '--registry', 'https://user:pass@mirror.example/'], {}],
    [['upgrade', '--check', '--compat-matrix-root', 'https://matrix.example/?x=1'], {}],
    [['install', '--check'], { DSH_PI_CTL_REGISTRY: '' }],
    [['install', '--check'], { DSH_PI_CTL_REGISTRY: 'file:///tmp' }],
    [['doctor', '--registry', 'https://mirror.example/'], {}],
  ]) {
    writeFileSync(log, '')
    const result = run(['--json', ...args], { FIXTURE_FETCH_LOG: log, ...extra })
    expect(result.status, `${args.join(' ')}: ${result.stdout}${result.stderr}`).toBe(2)
    expect(readFileSync(log, 'utf8')).toBe('')
  }
})

test('install records only the selected Profile and does not persist an implicit default dsh_home', async () => {
  const savedEnv = {
    DSH_HOME: process.env.DSH_HOME,
    DSH_PI_CTL_PROFILE: process.env.DSH_PI_CTL_PROFILE,
    DSH_PI_CTL_REGISTRY: process.env.DSH_PI_CTL_REGISTRY,
    DSH_PI_CTL_COMPAT_MATRIX_ROOT: process.env.DSH_PI_CTL_COMPAT_MATRIX_ROOT,
  }
  for (const key of Object.keys(savedEnv)) delete process.env[key]
  const sdkManifest = join(scene.profileDir, 'node_modules', '@xmoon76', 'dsh-pi-tui', 'package.json')
  writeFileSync(sdkManifest, JSON.stringify({ ...JSON.parse(readFileSync(sdkManifest, 'utf8')), version: '0.5.9' }))
  const data = JSON.parse(readFileSync(metadata, 'utf8'))
  const savedFetch = globalThis.fetch
  globalThis.fetch = async url => {
    const path = new URL(url).pathname
    if (path.endsWith('/' + encodeURIComponent('@xmoon76/dsh-pi-tui'))) return Response.json(data.pack)
    if (path.endsWith('/v0.5.9/src/dsh-compat-matrix.json')) return Response.json(data.matrix)
    throw Error('Unexpected URL ' + url)
  }
  try {
    const configPath = join(scene.root, 'default-home.toml')
    writeFileSync(configPath, `dsh_anchor=${JSON.stringify(scene.anchor)}\n`)
    const config = {
      configPath, dshAnchor: scene.anchor, stored: { dsh_anchor: scene.anchor },
      sources: { profile: 'default', dsh_home: 'default', dsh_anchor: 'file' },
    }
    const result = await smartInstall(config, { check: false, upgrade: false, human: true, extra: [] }, new AbortController().signal)
    expect(result).toMatchObject({ kind: 'ok', value: { profile: scene.profile, changed: false } })
    const saved = readFileSync(configPath, 'utf8')
    expect(saved).toContain(`profile = "${scene.profile}"`)
    expect(saved).not.toContain('dsh_home')
  } finally {
    globalThis.fetch = savedFetch
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
})

test('in-window untested DSH passes check with warning and rollback command, and requires --yes outside a TTY', () => {
  const data = JSON.parse(readFileSync(metadata, 'utf8'))
  data.matrix.current.dshBefore = '0.3.0-0'
  writeFileSync(metadata, JSON.stringify(data))
  runtime('0.2.2-rc.6')

  const checked = run(['--json', 'upgrade', '--check'])
  expect(checked.status, checked.stdout + checked.stderr).toBe(0)
  expect(body(checked).value).toMatchObject({
    target: '0.5.9', compatible: true, untestedDsh: true, rollbackCommand: 'dsh-pi-ctl upgrade 1.0.0',
  })
  expect(body(checked).value.guidance.join('\n')).toMatch(/not in the tested list/i)
  expect(body(checked).value.guidance.join('\n')).toMatch(/dsh-pi-ctl upgrade 1\.0\.0.*data formats/i)

  const refused = run(['--profile', 'new', 'install'])
  expect(refused.status).toBe(1)
  expect(body(refused).code).toBe('CTL_UNTESTED_CONFIRMATION_REQUIRED')
  expect(installerCalls()).toEqual([])

  const confirmed = run(['--profile', 'new', 'install', '--yes'])
  expect(confirmed.status, confirmed.stdout + confirmed.stderr).toBe(0)
  expect(confirmed.stderr).toMatch(/not in the tested list/i)
  expect(body(confirmed).value).toMatchObject({ installed: '0.5.9', changed: true, untestedDsh: true })
  expect(installerCalls()).toHaveLength(1)

  const noop = run(['--profile', 'new', 'upgrade'])
  expect(noop.status, noop.stdout + noop.stderr).toBe(0)
  expect(body(noop).value).toMatchObject({ installed: '0.5.9', changed: false, untestedDsh: true })
  expect(installerCalls()).toHaveLength(1)
})

test('in-window untested DSH works with authoritative next/explicit matrices and fails closed without dshBefore', () => {
  // Missing dshBefore must fail closed even when DSH >= lastRow.dshFrom and engines.dsh matches.
  runtime('0.2.2-rc.6')
  const noBound = run(['--json', 'upgrade', '--check'])
  expect(noBound.status).toBe(1)
  expect(body(noBound).value).toMatchObject({ compatible: false, untestedDsh: false, target: null })
  expect(installerCalls()).toEqual([])

  // Authoritative matrix (e.g. next tag or explicit rollback version) uses its own window.
  const data = JSON.parse(readFileSync(metadata, 'utf8'))
  data.matrix.current.dshBefore = '0.3.0-0'
  data.pack.versions['0.6.0-rc.1'] = {
    ...release('0.6.0-rc.1'),
    engines: { node: '>=24.9.0', dsh: '>=0.3.0-rc.2 <0.3.1-0' },
  }
  data.pack['dist-tags'].next = '0.6.0-rc.1'
  data.nextMatrix = {
    current: { since: '0.6.0-rc.1', dshBefore: '0.3.1-0', upgradeDsh: '0.3.0-rc.3' },
    matrix: [{ dshFrom: '0.3.0-rc.2', tui: '0.6.0-rc.1', versions: ['0.3.0-rc.2', '0.3.0-rc.3'] }],
  }
  writeFileSync(metadata, JSON.stringify(data))
  runtime('0.3.0-rc.4')

  const checked = run(['--json', 'install', 'next', '--check'])
  expect(checked.status, checked.stdout + checked.stderr).toBe(0)
  expect(body(checked).value).toMatchObject({
    target: '0.6.0-rc.1', compatible: true, untestedDsh: true,
  })

  const refused = run(['--profile', 'new', 'install', 'next'])
  expect(refused.status).toBe(1)
  expect(body(refused).code).toBe('CTL_UNTESTED_CONFIRMATION_REQUIRED')
  expect(installerCalls()).toEqual([])

  const confirmed = run(['--profile', 'new', 'install', 'next', '--yes'])
  expect(confirmed.status, confirmed.stdout + confirmed.stderr).toBe(0)
  expect(body(confirmed).value).toMatchObject({ installed: '0.6.0-rc.1', changed: true, untestedDsh: true })
  expect(installerCalls()).toHaveLength(1)
})

test('--force allows out-of-window installation with danger warning and rollback command, only documented in help', () => {
  const data = JSON.parse(readFileSync(metadata, 'utf8'))
  data.matrix.current.dshBefore = '0.3.0-0'
  writeFileSync(metadata, JSON.stringify(data))
  runtime('0.3.0-rc.1')

  const denied = run(['upgrade', '0.5.9'])
  expect(denied.status).toBe(1)
  expect(denied.stdout + denied.stderr).not.toContain('--force')
  expect(run(['upgrade', '--check', '--force']).status).toBe(2)

  for (const entry of ['install', 'upgrade']) {
    const help = scene.run([entry, '--help'])
    expect(help.status).toBe(0)
    expect(help.stdout).toMatch(/--force.*DANGEROUS/i)
    expect(help.stdout).toContain('--yes')
  }

  const forced = run(['upgrade', '0.5.9', '--force'])
  expect(forced.status, forced.stdout + forced.stderr).toBe(0)
  expect(forced.stderr).toMatch(/WARNING: --force bypasses compatibility checks/i)
  expect(forced.stderr).toMatch(/dsh-pi-ctl upgrade 1\.0\.0.*data formats/i)
  expect(body(forced).value).toMatchObject({ installed: '0.5.9', target: '0.5.9', changed: true, compatible: false })
  expect(installerCalls()).toHaveLength(1)
})

test('client-local install, upgrade and doctor --online ignore a dangling default_host and reject --host', () => {
  writeFileSync(scene.config, readFileSync(scene.config, 'utf8') + 'default_host = "dangling"\n')
  for (const args of [['--json', 'upgrade', '--check'], ['--json', 'doctor', '--online']]) {
    const result = run(args)
    expect(result.status, result.stdout + result.stderr).toBe(0)
    expect(body(result).kind).toBe('ok')
  }
  expect(installerCalls()).toEqual([])
  expect(scene.calls()).toEqual([])
  for (const args of [['--json', '--host', 'lab', 'install', '--check'], ['--json', '--host', 'lab', 'upgrade', '--check']]) {
    const refused = run(args)
    expect(refused.status, args.join(' ')).toBe(2)
    expect(refused.stdout + refused.stderr).toMatch(/--host/)
  }
})
