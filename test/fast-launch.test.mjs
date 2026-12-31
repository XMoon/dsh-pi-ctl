import { afterEach, beforeEach, expect, test } from 'vitest'
import { createHash } from 'node:crypto'
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { spawn, spawnSync } from 'node:child_process'
import { consumer } from './support/consumer.mjs'
import { runInPty } from './support/pty.mjs'
import { loadConfig } from '../dist/config.js'
import { locateRuntime } from '../dist/discovery.js'
import { delegationArguments } from '../dist/delegation.js'
import {
  FastLaunchCacheError,
  managedOverlayCacheDir,
  parseLocalTuiFastArgs,
  prepareFastTuiLaunch,
  publishManagedOverlay,
} from '../dist/fast-launch.js'

const SAMPLE_CONTENT = JSON.stringify([{ id: 'row-a', name: '@fixture/row-a', disabled: true }]) + '\n'
const SAMPLE_SHA = createHash('sha256').update(SAMPLE_CONTENT, 'utf8').digest('hex')
const SAMPLE_FILENAME = 'overlay-' + SAMPLE_SHA.slice(0, 16) + '.json'
const ELIGIBLE_HOST = { platform: 'linux' }
const cacheDirOf = env => join(env.XDG_CONFIG_HOME, 'dsh-pi-ctl', 'startup-overlays', 'v1')
const launcherSource = trace => `import { appendFileSync } from 'node:fs'
const record = {
  argv: process.argv.slice(2),
  pid: process.pid,
  home: process.env.DSH_HOME ?? null,
  cwd: process.cwd(),
  tty: [process.stdin.isTTY === true, process.stdout.isTTY === true, process.stderr.isTTY === true],
}
appendFileSync(${JSON.stringify(trace)}, JSON.stringify(record) + '\\n')
console.log(JSON.stringify(record))
process.exitCode = 7
`
const overlaySource = (trace, modePath) => `import { createHash } from 'node:crypto'
import { appendFileSync, existsSync, readFileSync } from 'node:fs'
export const SUPERVISOR_OVERLAY_SCHEMA_VERSION = 1
export function computeSupervisorOverlayProjection(input) {
  appendFileSync(${JSON.stringify(trace)}, JSON.stringify({ method: 'computeSupervisorOverlayProjection', input }) + '\\n')
  const mode = existsSync(${JSON.stringify(modePath)}) ? JSON.parse(readFileSync(${JSON.stringify(modePath)}, 'utf8')) : {}
  if (mode.throw) throw new Error('secret path /private/secret token')
  if (mode.ineligible) return { kind: 'ineligible', reason: 'bundle-incompatible' }
  if (mode.raw !== undefined) return mode.raw
  const content = mode.content ?? ${JSON.stringify(SAMPLE_CONTENT)}
  const sha256 = createHash('sha256').update(content, 'utf8').digest('hex')
  const result = {
    kind: 'eligible',
    schemaVersion: 1,
    filename: 'overlay-' + sha256.slice(0, 16) + '.json',
    content,
    entries: [{ id: 'row-a', name: '@fixture/row-a', disabled: true }],
  }
  return { ...result, ...(mode.override ?? {}) }
}
`

function fastScene() {
  const scene = consumer()
  const trace = join(scene.root, 'fast-trace.jsonl')
  const launchTrace = join(scene.root, 'launch.jsonl')
  const modePath = join(scene.root, 'projection-mode.json')
  writeFileSync(scene.anchor, JSON.stringify({ ...JSON.parse(readFileSync(scene.anchor, 'utf8')), version: '0.5.0-local' }))
  const profilePkgPath = join(scene.profileDir, 'package.json')
  writeFileSync(profilePkgPath, JSON.stringify({
    ...JSON.parse(readFileSync(profilePkgPath, 'utf8')),
    dependencies: { '@xmoon76/dsh-pi-tui': 'file:../pitui-local' },
  }))
  const sdkManifestPath = join(scene.sdkDir, 'package.json')
  const pkg = JSON.parse(readFileSync(sdkManifestPath, 'utf8'))
  writeFileSync(sdkManifestPath, JSON.stringify({
    ...pkg,
    version: '0.9.0-local',
    dshPiTuiInternalCapabilities: {
      osc7577ClientHandoff: 1,
      hostReplacementClientHandoff: 1,
      osc7577ManagedOverlayHandoff: 1,
      supervisorFastOverlay: 1,
    },
    exports: {
      './package.json': './package.json',
      './native-client': './index.mjs',
      './supervisor-overlay': './supervisor-overlay.mjs',
    },
  }))
  writeFileSync(join(scene.sdkDir, 'supervisor-overlay.mjs'), overlaySource(trace, modePath))
  writeFileSync(join(dirname(scene.anchor), 'bin.js'), launcherSource(launchTrace), { mode: 0o755 })
  const loaded = loadConfig({ config: scene.config }, scene.env)
  const selected = { ...loaded, profile: loaded.profile ?? scene.profile }
  return {
    ...scene,
    selected,
    runtime: locateRuntime(selected),
    trace,
    launchTrace,
    modePath,
    sdkManifestPath,
    profilePkgPath,
  }
}

function traceOf(scene) {
  if (!existsSync(scene.trace)) return []
  return readFileSync(scene.trace, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse)
}

function launchesOf(scene) {
  if (!existsSync(scene.launchTrace)) return []
  return readFileSync(scene.launchTrace, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse)
}

function ptyEnv(scene, extra = {}) {
  return { ...scene.env, ...extra }
}

async function prepare(scene, overrides = {}) {
  const stderr = []
  const result = await prepareFastTuiLaunch({
    route: { prefix: [], entry: 'tui', args: [], implicit: true },
    config: scene.selected,
    target: { kind: 'local' },
    runtime: scene.runtime,
    env: scene.env,
    cwd: scene.root,
    isTTY: true,
    ...ELIGIBLE_HOST,
    writeStderr: text => stderr.push(text),
    ...overrides,
  })
  return { result, stderr: stderr.join('') }
}

let scene
beforeEach(() => { scene = fastScene() })
afterEach(() => scene.close())

test('parseLocalTuiFastArgs accepts only the positive launcher prefix and known interactive args', () => {
  const cwd = resolve('.ctl-test', 'parse-cwd')
  const positive = [
    [[], []],
    [['-c'], []],
    [['--continue'], []],
    [['--session'], []],
    [['--session', 'abc'], []],
    [['--session=abc'], []],
    [['--preset', 'standard'], []],
    [['--preset=standard'], []],
    [['--patch', 'a.yml', '--patch=b.yml'], [resolve(cwd, 'a.yml'), resolve(cwd, 'b.yml')]],
    [['--patch', 'a b.yml', '--session'], [resolve(cwd, 'a b.yml')]],
    [['--patch=rel.yml', '-c'], [resolve(cwd, 'rel.yml')]],
    [['--patch=-c'], [resolve(cwd, '-c')]],
    [['--session', 'abc', '--preset', 'standard'], []],
    [['-c', '-c'], []],
  ]
  for (const [args, userOverlayPaths] of positive) {
    const copy = [...args]
    expect(parseLocalTuiFastArgs(args, cwd), JSON.stringify(args)).toEqual({ eligible: true, userOverlayPaths })
    expect(args).toEqual(copy)
  }
  const negative = [
    ['--patch'],
    ['--patch', '--session'],
    ['--patch', ''],
    ['--patch='],
    ['--patch=a\0b'],
    ['--patch', 'a\0b'],
    ['--'],
    ['--dump-config'],
    ['--dump-default-config'],
    ['--dump-config-schema'],
    ['--from-default-profile', 'x'],
    ['--profile', 'x'],
    ['-h'],
    ['--help'],
    ['-V'],
    ['--version'],
    ['--relogin'],
    ['remote'],
    ['daemon'],
    ['web'],
    ['acp'],
    ['plugin'],
    ['tui'],
    ['unknown'],
    ['--unknown'],
    ['--session', 'abc', '--patch', 'late.yml'],
    ['-c', '--session'],
    ['--session', 'abc', '--continue'],
    ['--continue', '--session'],
    ['--session', '-c'],
    ['--preset'],
    ['--preset', ''],
    ['--preset', '-c'],
    ['--preset='],
    ['-c', '--'],
  ]
  for (const args of negative) {
    expect(parseLocalTuiFastArgs(args, cwd), JSON.stringify(args)).toEqual({ eligible: false })
  }
})

test('delegationArguments inserts the managed overlay before user args only for local TUI', () => {
  const route = { prefix: [], entry: 'tui', args: ['--session', 'abc'], implicit: false }
  expect(delegationArguments(route, 'p', { kind: 'local' }, '/cache/overlay.json')).toEqual([
    '--profile', 'p', '--patch', '/cache/overlay.json', '--session', 'abc',
  ])
  expect(delegationArguments(route, 'p', { kind: 'remote', baseUrl: 'https://lab.example.invalid/' }, '/cache/overlay.json')).toEqual([
    '--profile', 'p', 'remote', 'https://lab.example.invalid/', '--session', 'abc',
  ])
  expect(delegationArguments({ prefix: [], entry: 'daemon', args: ['status'], implicit: false }, 'p', { kind: 'local' }, '/cache/overlay.json')).toEqual([
    '--profile', 'p', 'daemon', 'status',
  ])
})

test('prepareFastTuiLaunch qualifies the stock fixture and publishes a canonical private cache file', async () => {
  const { result, stderr } = await prepare(scene)
  expect(stderr).toBe('')
  expect(result).toMatchObject({ kind: 'fast', runtime: scene.runtime, reused: false })
  const expectedDir = cacheDirOf(scene.env)
  expect(result.overlayPath).toBe(join(expectedDir, SAMPLE_FILENAME))
  expect(realpathSync(result.overlayPath)).toBe(result.overlayPath)
  expect(readFileSync(result.overlayPath, 'utf8')).toBe(SAMPLE_CONTENT)
  expect(existsSync(join(dirname(scene.config), 'startup-overlays'))).toBe(false)
  if (process.platform !== 'win32') {
    expect(statSync(result.overlayPath).mode & 0o777).toBe(0o600)
    for (const dir of [join(expectedDir, '..'), join(expectedDir, '..', '..'), expectedDir]) {
      expect(statSync(dir).mode & 0o777).toBe(0o700)
      expect(statSync(dir).uid).toBe(process.getuid())
    }
  }
  const trace = traceOf(scene)
  expect(trace).toHaveLength(1)
  expect(trace[0].input).toMatchObject({
    installAnchor: scene.runtime.dshAnchor,
    profileName: scene.profile,
    profileDir: scene.profileDir,
    pituiPackageRoot: realpathSync(scene.sdkDir),
    userOverlayPaths: [],
    platform: 'linux',
  })
  const reused = await prepare(scene)
  expect(reused.result).toMatchObject({ kind: 'fast', reused: true, overlayPath: result.overlayPath })
  expect(reused.stderr).toBe('')
  expect(traceOf(scene)).toHaveLength(2)
})

test('prepareFastTuiLaunch uses the real host facts and qualifies on macOS, Linux and Windows', async () => {
  const eligible = process.platform === 'darwin' || process.platform === 'linux' || process.platform === 'win32'
  const stderr = []
  const result = await prepareFastTuiLaunch({
    route: { prefix: [], entry: 'tui', args: [], implicit: true },
    config: scene.selected,
    target: { kind: 'local' },
    runtime: scene.runtime,
    env: scene.env,
    cwd: scene.root,
    isTTY: true,
    writeStderr: text => stderr.push(text),
  })
  expect(stderr).toEqual([])
  if (eligible) {
    expect(result).toMatchObject({ kind: 'fast', runtime: scene.runtime, reused: false })
    expect(result.overlayPath).toBe(join(realpathSync(cacheDirOf(scene.env)), SAMPLE_FILENAME))
    expect(readFileSync(result.overlayPath, 'utf8')).toBe(SAMPLE_CONTENT)
    expect(traceOf(scene)).toHaveLength(1)
    expect(traceOf(scene)[0].input.platform).toBe(process.platform)
  }
  else {
    expect(result.kind).toBe('full')
    expect(existsSync(cacheDirOf(scene.env))).toBe(false)
    expect(traceOf(scene)).toEqual([])
  }
})

test('platform win32 qualifies and publishes the managed overlay', async () => {
  const { result, stderr } = await prepare(scene, { platform: 'win32' })
  expect(stderr).toBe('')
  expect(result).toMatchObject({ kind: 'fast', runtime: scene.runtime, reused: false })
  expect(result.overlayPath).toBe(join(realpathSync(cacheDirOf(scene.env)), SAMPLE_FILENAME))
  expect(realpathSync(result.overlayPath)).toBe(result.overlayPath)
  expect(readFileSync(result.overlayPath, 'utf8')).toBe(SAMPLE_CONTENT)
  const trace = traceOf(scene)
  expect(trace).toHaveLength(1)
  expect(trace[0].input.platform).toBe('win32')
  const reused = await prepare(scene, { platform: 'win32' })
  expect(reused.result).toMatchObject({ kind: 'fast', reused: true, overlayPath: result.overlayPath })
  expect(reused.stderr).toBe('')
})

test('local link/file/workspace installs and arbitrary DSH/PiTUI versions qualify', async () => {
  const anchorPackage = JSON.parse(readFileSync(scene.anchor, 'utf8'))
  writeFileSync(scene.anchor, JSON.stringify({ ...anchorPackage, version: '9.9.9-local' }))
  const runtime = locateRuntime(scene.selected)
  expect(runtime.dshVersion).toBe('9.9.9-local')
  const sdkPackage = JSON.parse(readFileSync(scene.sdkManifestPath, 'utf8'))
  writeFileSync(scene.sdkManifestPath, JSON.stringify({ ...sdkPackage, version: '0.9.9-local' }))
  const profilePackage = JSON.parse(readFileSync(scene.profilePkgPath, 'utf8'))
  for (const spec of ['link:../pitui', 'file:../pitui.tgz', 'workspace:*', '>=0.9.0 <1.0.0', 'latest']) {
    writeFileSync(scene.profilePkgPath, JSON.stringify({
      ...profilePackage,
      dependencies: { '@xmoon76/dsh-pi-tui': spec },
    }))
    const { result, stderr } = await prepare(scene, { runtime })
    expect(result.kind, spec).toBe('fast')
    expect(stderr, spec).toBe('')
  }
  expect(traceOf(scene)).toHaveLength(5)
})

test.skipIf(process.platform === 'win32')('Linux arm64 qualifies with arbitrary Node, DSH and PiTUI versions without launcher Node probing', () => {
  const preload = join(scene.root, 'force-host-runtime.mjs')
  writeFileSync(preload, `Object.defineProperty(process, 'arch', { value: 'arm64', enumerable: true, configurable: true })
Object.defineProperty(process.versions, 'node', { value: '26.13.1', enumerable: true, configurable: true })
`)
  const worker = join(scene.root, 'prepare-worker.mjs')
  writeFileSync(worker, `import { readFileSync } from 'node:fs'
import { prepareFastTuiLaunch } from ${JSON.stringify(pathToFileURL(resolve('dist/fast-launch.js')).href)}
const input = JSON.parse(readFileSync(process.argv[2], 'utf8'))
const stderr = []
const result = await prepareFastTuiLaunch({ ...input, writeStderr: text => stderr.push(text) })
process.stdout.write(JSON.stringify({ kind: result.kind, stderr }))
`)
  const anchorPackage = JSON.parse(readFileSync(scene.anchor, 'utf8'))
  writeFileSync(scene.anchor, JSON.stringify({ ...anchorPackage, version: '9.9.9-local' }))
  const runtime = locateRuntime(scene.selected)
  const sdkPackage = JSON.parse(readFileSync(scene.sdkManifestPath, 'utf8'))
  writeFileSync(scene.sdkManifestPath, JSON.stringify({ ...sdkPackage, version: '9.9.9-local' }))
  const env = { ...scene.env, XDG_CONFIG_HOME: join(scene.root, 'child-xdg') }
  const request = join(scene.root, 'prepare-request.json')
  writeFileSync(request, JSON.stringify({
    route: { prefix: [], entry: 'tui', args: [], implicit: true },
    config: { ...scene.selected, dshAnchor: undefined },
    target: { kind: 'local' },
    runtime,
    env,
    cwd: scene.root,
    isTTY: true,
    platform: 'linux',
  }))
  const childEnv = {
    ...Object.fromEntries(Object.entries(scene.env).filter(([, value]) => value !== undefined)),
    PATH: join(scene.root, 'no-node-on-path'),
  }
  const result = spawnSync(process.execPath, ['--import', pathToFileURL(preload).href, worker, request], {
    encoding: 'utf8',
    env: childEnv,
    timeout: 15_000,
  })
  expect(result.error).toBeUndefined()
  expect(result.status, result.stderr).toBe(0)
  expect(JSON.parse(result.stdout)).toEqual({ kind: 'fast', stderr: [] })
  expect(traceOf(scene)).toHaveLength(1)
  expect(existsSync(cacheDirOf(env))).toBe(true)
})

test('unsupported platform, non-TTY, routes, args and capabilities fall back silently without projection or cache', async () => {
  const cases = [
    ['freebsd', { platform: 'freebsd' }],
    ['non-tty', { isTTY: false }],
    ['remote target', { target: { kind: 'remote', baseUrl: 'https://lab.example.invalid/dsh/' } }],
    ['daemon route', { route: { prefix: [], entry: 'daemon', args: [], implicit: false } }],
    ['web route', { route: { prefix: [], entry: 'web', args: [], implicit: false } }],
    ['acp route', { route: { prefix: [], entry: 'acp', args: [], implicit: false } }],
    ['plugin route', { route: { prefix: [], entry: 'plugin', args: [], implicit: false } }],
    ['help arg', { route: { prefix: [], entry: 'tui', args: ['--help'], implicit: false } }],
    ['late patch arg', { route: { prefix: [], entry: 'tui', args: ['--session', 'abc', '--patch', 'late.yml'], implicit: false } }],
  ]
  for (const [name, overrides] of cases) {
    const { result, stderr } = await prepare(scene, overrides)
    expect(result.kind, name).toBe('full')
    expect(stderr, name).toBe('')
  }
  expect(traceOf(scene)).toEqual([])
  expect(existsSync(cacheDirOf(scene.env))).toBe(false)

  const pituiPackage = JSON.parse(readFileSync(scene.sdkManifestPath, 'utf8'))
  for (const [name, mutate] of [
    ['missing fast capability', pkg => { delete pkg.dshPiTuiInternalCapabilities.supervisorFastOverlay }],
    ['missing capabilities', pkg => { delete pkg.dshPiTuiInternalCapabilities }],
    ['null capabilities', pkg => { pkg.dshPiTuiInternalCapabilities = null }],
  ]) {
    const pkg = structuredClone(pituiPackage)
    mutate(pkg)
    writeFileSync(scene.sdkManifestPath, JSON.stringify(pkg))
    const { result, stderr } = await prepare(scene)
    expect(result.kind, name).toBe('full')
    expect(stderr, name).toBe('')
  }
  expect(traceOf(scene)).toEqual([])
  expect(existsSync(cacheDirOf(scene.env))).toBe(false)

  const profilePackage = JSON.parse(readFileSync(scene.profilePkgPath, 'utf8'))
  writeFileSync(scene.profilePkgPath, JSON.stringify({ ...profilePackage, dependencies: {} }))
  const undeclared = await prepare(scene)
  expect(undeclared.result.kind).toBe('full')
  expect(undeclared.stderr).toBe('')
  expect(traceOf(scene)).toEqual([])
  expect(existsSync(cacheDirOf(scene.env))).toBe(false)
})

test('fast startup still qualifies when osc7577ManagedOverlayHandoff is absent', async () => {
  const pituiPackage = JSON.parse(readFileSync(scene.sdkManifestPath, 'utf8'))
  delete pituiPackage.dshPiTuiInternalCapabilities.osc7577ManagedOverlayHandoff
  writeFileSync(scene.sdkManifestPath, JSON.stringify(pituiPackage))
  const { result, stderr } = await prepare(scene)
  expect(result.kind).toBe('fast')
  expect(stderr).toBe('')
  expect(traceOf(scene)).toHaveLength(1)
  expect(existsSync(cacheDirOf(scene.env))).toBe(true)
})

test('DSH source dependencies do not block fast startup', async () => {
  const dshPackage = JSON.parse(readFileSync(scene.runtime.dshAnchor, 'utf8'))
  for (const spec of ['workspace:*', 'file:../dsh', 'link:../dsh', 'portal:../dsh', 'patch:../dsh.patch']) {
    writeFileSync(scene.runtime.dshAnchor, JSON.stringify({
      ...dshPackage,
      dependencies: { '@deepseek-ai/dsh-base': spec },
    }))
    const { result, stderr } = await prepare(scene)
    expect(result.kind, spec).toBe('fast')
    expect(stderr, spec).toBe('')
  }
  expect(traceOf(scene)).toHaveLength(5)
})

test.skipIf(process.platform === 'win32')('link: and file: PiTUI packages linked outside profile node_modules qualify', async () => {
  const external = join(scene.root, 'external-pitui')
  renameSync(scene.sdkDir, external)
  symlinkSync(external, scene.sdkDir, 'dir')
  const profilePackage = JSON.parse(readFileSync(scene.profilePkgPath, 'utf8'))
  for (const spec of ['link:../external-pitui', 'file:../external-pitui.tgz']) {
    writeFileSync(scene.profilePkgPath, JSON.stringify({
      ...profilePackage,
      dependencies: { '@xmoon76/dsh-pi-tui': spec },
    }))
    const linked = await prepare(scene)
    expect(linked.result.kind, spec).toBe('fast')
    expect(linked.stderr, spec).toBe('')
  }
  expect(traceOf(scene)).toHaveLength(2)
  expect(existsSync(join(cacheDirOf(scene.env), SAMPLE_FILENAME))).toBe(true)
})

test.skipIf(process.platform === 'win32')('symlinked supervisor-overlay helper in the trusted PiTUI package qualifies', async () => {
  const target = join(scene.sdkDir, 'supervisor-overlay.mjs')
  const outside = join(scene.root, 'outside-overlay.mjs')
  renameSync(target, outside)
  symlinkSync(outside, target)
  const linked = await prepare(scene, {
    route: { prefix: [], entry: 'tui', args: ['--patch', 'secret-user-path.yml'], implicit: false },
  })
  expect(linked.result.kind).toBe('fast')
  expect(linked.stderr).toBe('')
  expect(linked.stderr).not.toContain(scene.root)
  expect(traceOf(scene)).toHaveLength(1)
  expect(existsSync(cacheDirOf(scene.env))).toBe(true)
})

test('missing export and invalid helper exports emit one secret-free helper-import diagnostic', async () => {
  const packagePath = join(scene.sdkDir, 'package.json')
  const originalPackage = readFileSync(packagePath, 'utf8')
  const pkg = JSON.parse(originalPackage)
  delete pkg.exports['./supervisor-overlay']
  writeFileSync(packagePath, JSON.stringify(pkg))
  const missingExport = await prepare(scene, { route: { prefix: [], entry: 'tui', args: ['--patch', 'secret.yml'], implicit: false } })
  expect(missingExport.result.kind).toBe('full')
  expect(missingExport.stderr).toBe('dsh-pi-ctl: fast startup unavailable (helper-import:err_package_path_not_exported); continuing with full launch.\n')
  expect(missingExport.stderr).not.toContain('secret.yml')
  expect(missingExport.stderr).not.toContain(scene.root)
  expect(existsSync(cacheDirOf(scene.env))).toBe(false)

  scene.close()
  scene = fastScene()
  const modulePath = join(scene.sdkDir, 'supervisor-overlay.mjs')
  writeFileSync(modulePath, 'export const SUPERVISOR_OVERLAY_SCHEMA_VERSION = 1\nexport const computeSupervisorOverlayProjection = 1\n')
  const wrongExport = await prepare(scene)
  expect(wrongExport.result.kind).toBe('full')
  expect(wrongExport.stderr).toBe('dsh-pi-ctl: fast startup unavailable (helper-import); continuing with full launch.\n')
  expect(existsSync(cacheDirOf(scene.env))).toBe(false)
})

test('helper import failures preserve sanitized module error codes without paths', async () => {
  const helper = join(scene.sdkDir, 'supervisor-overlay.mjs')
  writeFileSync(helper, "import './missing-helper-module.mjs'\nexport const SUPERVISOR_OVERLAY_SCHEMA_VERSION = 1\nexport function computeSupervisorOverlayProjection() { return { kind: 'eligible' } }\n")
  const { result, stderr } = await prepare(scene, {
    route: { prefix: [], entry: 'tui', args: ['--patch', 'secret-user.yml'], implicit: false },
  })
  expect(result.kind).toBe('full')
  expect(stderr).toBe('dsh-pi-ctl: fast startup unavailable (helper-import:err_module_not_found); continuing with full launch.\n')
  expect(stderr).not.toContain(scene.root)
  expect(stderr).not.toContain('secret-user.yml')
  expect(existsSync(cacheDirOf(scene.env))).toBe(false)
})

test('projection ineligible falls back silently; thrown errors and invalid shapes diagnose once', async () => {
  writeFileSync(scene.modePath, JSON.stringify({ ineligible: true }))
  const ineligible = await prepare(scene)
  expect(ineligible.result.kind).toBe('full')
  expect(ineligible.stderr).toBe('')
  expect(existsSync(cacheDirOf(scene.env))).toBe(false)

  writeFileSync(scene.modePath, JSON.stringify({ throw: true }))
  const thrown = await prepare(scene)
  expect(thrown.result.kind).toBe('full')
  expect(thrown.stderr).toBe('dsh-pi-ctl: fast startup unavailable (projection); continuing with full launch.\n')
  expect(thrown.stderr).not.toMatch(/secret|private|\.ctl-test/)
  expect(existsSync(cacheDirOf(scene.env))).toBe(false)

  const overrides = [
    { kind: 'other' },
    { content: '' },
    { content: null },
    { filename: '' },
    { filename: 7 },
  ]
  for (const override of overrides) {
    writeFileSync(scene.modePath, JSON.stringify({ override }))
    const { result, stderr } = await prepare(scene)
    expect(result.kind, JSON.stringify(override).slice(0, 80)).toBe('full')
    expect(stderr, JSON.stringify(override).slice(0, 80)).toBe('dsh-pi-ctl: fast startup unavailable (overlay-validation); continuing with full launch.\n')
    expect(existsSync(cacheDirOf(scene.env))).toBe(false)
  }

  const largeContent = 'a'.repeat(512 * 1024 + 1)
  writeFileSync(scene.modePath, JSON.stringify({
    override: {
      schemaVersion: 2,
      dshVersion: 'ignored-dsh',
      pituiVersion: 'ignored-pitui',
      sha256: 'not-a-hash',
      content: largeContent,
    },
  }))
  const accepted = await prepare(scene)
  expect(accepted.result.kind).toBe('fast')
  expect(accepted.stderr).toBe('')
  expect(readFileSync(accepted.result.overlayPath, 'utf8')).toBe(largeContent)
})

test('DSH_PI_CTL_DEBUG=1 prints sanitized skipped reasons while default stays silent', async () => {
  const debugEnv = { ...scene.env, DSH_PI_CTL_DEBUG: '1' }
  for (const [name, overrides, expected] of [
    ['non-tty', { isTTY: false }, 'non-tty'],
    ['platform', { platform: 'freebsd' }, 'platform'],
    ['args', { route: { prefix: [], entry: 'tui', args: ['--patch', 'secret-user.yml', '--help'], implicit: false } }, 'args'],
  ]) {
    const { result, stderr } = await prepare(scene, { ...overrides, env: debugEnv })
    expect(result.kind, name).toBe('full')
    expect(stderr, name).toBe(`dsh-pi-ctl: fast startup skipped (${expected}); continuing with full launch.\n`)
    expect(stderr, name).not.toContain(scene.root)
    expect(stderr, name).not.toContain('secret-user')
    expect(existsSync(cacheDirOf(scene.env)), name).toBe(false)
  }
  const silent = await prepare(scene, { isTTY: false })
  expect(silent.stderr).toBe('')

  writeFileSync(scene.modePath, JSON.stringify({ ineligible: true }))
  const ineligible = await prepare(scene, { env: debugEnv })
  expect(ineligible.result.kind).toBe('full')
  expect(ineligible.stderr).toBe('dsh-pi-ctl: fast startup skipped (bundle-incompatible); continuing with full launch.\n')
  expect(existsSync(cacheDirOf(scene.env))).toBe(false)

  const pkg = JSON.parse(readFileSync(scene.sdkManifestPath, 'utf8'))
  delete pkg.dshPiTuiInternalCapabilities.supervisorFastOverlay
  writeFileSync(scene.sdkManifestPath, JSON.stringify(pkg))
  const noCapability = await prepare(scene, { env: debugEnv })
  expect(noCapability.result.kind).toBe('full')
  expect(noCapability.stderr).toBe('dsh-pi-ctl: fast startup skipped (capability); continuing with full launch.\n')
})

test('fast startup stays silent with extra projected rows or explicit user --patch arguments', async () => {
  const extraContent = JSON.stringify([
    { id: 'row-a', name: '@fixture/row-a', disabled: true },
    { id: 'custom-row', name: '@fixture/custom-row', disabled: true },
    { id: 'patched-row', name: '@fixture/patched-row', disabled: true },
  ]) + '\n'
  const extraFilename = 'overlay-' + createHash('sha256').update(extraContent, 'utf8').digest('hex').slice(0, 16) + '.json'
  writeFileSync(scene.modePath, JSON.stringify({
    content: extraContent,
    override: { entries: JSON.parse(extraContent) },
  }))
  const extra = await prepare(scene)
  expect(extra.result.kind).toBe('fast')
  expect(extra.stderr).toBe('')
  expect(extra.result.overlayPath).toBe(join(cacheDirOf(scene.env), extraFilename))
  expect(readFileSync(extra.result.overlayPath, 'utf8')).toBe(extraContent)

  const sensitiveRoute = { prefix: [], entry: 'tui', args: ['--patch', 'secret-user.yml', '--session', 'secret-session'], implicit: false }
  writeFileSync(scene.modePath, JSON.stringify({}))
  const userPatch = await prepare(scene, { route: sensitiveRoute })
  expect(userPatch.result.kind).toBe('fast')
  expect(userPatch.stderr).toBe('')
  expect(userPatch.stderr).not.toMatch(/secret|\.ctl-test|chosen/)
  expect(userPatch.result.overlayPath).toBe(join(cacheDirOf(scene.env), SAMPLE_FILENAME))
  expect(traceOf(scene)[1].input.userOverlayPaths).toEqual([join(scene.root, 'secret-user.yml')])

  writeFileSync(scene.modePath, JSON.stringify({
    content: extraContent,
    override: { entries: JSON.parse(extraContent) },
  }))
  const both = await prepare(scene, { route: sensitiveRoute })
  expect(both.result).toMatchObject({ kind: 'fast', reused: true, overlayPath: extra.result.overlayPath })
  expect(both.stderr).toBe('')
})

test('publishManagedOverlay creates owner-only cache files, reuses hits by inode and ignores --config', async () => {
  const env = { XDG_CONFIG_HOME: join(scene.root, 'xdg') }
  expect(managedOverlayCacheDir(env)).toBe(join(scene.root, 'xdg', 'dsh-pi-ctl', 'startup-overlays', 'v1'))
  const first = publishManagedOverlay(SAMPLE_FILENAME, SAMPLE_CONTENT, env)
  expect(first.reused).toBe(false)
  const dir = cacheDirOf(env)
  expect(first.path).toBe(join(realpathSync(dir), SAMPLE_FILENAME))
  expect(realpathSync(first.path)).toBe(first.path)
  expect(readFileSync(first.path, 'utf8')).toBe(SAMPLE_CONTENT)
  expect(readdirSync(dir)).toEqual([SAMPLE_FILENAME])
  if (process.platform !== 'win32') {
    expect(statSync(first.path).mode & 0o777).toBe(0o600)
    expect(statSync(first.path).uid).toBe(process.getuid())
    for (const directory of [dirname(dir), dirname(dirname(dir)), dir]) {
      expect(statSync(directory).mode & 0o777).toBe(0o700)
      expect(statSync(directory).uid).toBe(process.getuid())
    }
  }
  const before = statSync(first.path, { bigint: true })
  const second = publishManagedOverlay(SAMPLE_FILENAME, SAMPLE_CONTENT, env)
  expect(second).toEqual({ path: first.path, reused: true })
  const after = statSync(second.path, { bigint: true })
  expect(after.ino).toBe(before.ino)
  expect(after.mtimeNs).toBe(before.mtimeNs)
  expect(readdirSync(dir)).toEqual([SAMPLE_FILENAME])

  const isolated = await prepare(scene)
  expect(isolated.result.overlayPath).toBe(join(realpathSync(cacheDirOf(scene.env)), SAMPLE_FILENAME))
  expect(existsSync(join(dirname(scene.config), 'startup-overlays'))).toBe(false)
})

test.skipIf(process.platform === 'win32')('symlinked XDG_CONFIG_HOME ancestors are canonicalized in the published path', () => {
  const real = join(scene.root, 'real-config-home')
  const linked = join(scene.root, 'linked-config-home')
  mkdirSync(real, { mode: 0o700 })
  symlinkSync(real, linked, 'dir')
  const env = { XDG_CONFIG_HOME: linked }
  const published = publishManagedOverlay(SAMPLE_FILENAME, SAMPLE_CONTENT, env)
  expect(published.path).toBe(join(realpathSync(real), 'dsh-pi-ctl', 'startup-overlays', 'v1', SAMPLE_FILENAME))
  expect(realpathSync(published.path)).toBe(published.path)
  expect(readFileSync(published.path, 'utf8')).toBe(SAMPLE_CONTENT)
})

test('eight concurrent publishers converge on one immutable file with no temp leftovers', async () => {
  const env = { XDG_CONFIG_HOME: join(scene.root, 'race-xdg') }
  const worker = join(scene.root, 'publish-worker.mjs')
  writeFileSync(worker, `import { publishManagedOverlay } from ${JSON.stringify(pathToFileURL(resolve('dist/fast-launch.js')).href)}
const result = publishManagedOverlay(${JSON.stringify(SAMPLE_FILENAME)}, ${JSON.stringify(SAMPLE_CONTENT)}, process.env)
process.stdout.write(JSON.stringify(result))
`)
  const runWorker = () => new Promise((resolvePromise, reject) => {
    const child = spawn(process.execPath, [worker], { env: { ...process.env, XDG_CONFIG_HOME: env.XDG_CONFIG_HOME }, stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', chunk => { stdout += chunk })
    child.stderr.on('data', chunk => { stderr += chunk })
    child.once('error', reject)
    child.once('close', code => {
      if (code !== 0) reject(new Error(`publisher exited ${code}: ${stderr}`))
      else resolvePromise(JSON.parse(stdout))
    })
  })
  const results = await Promise.all(Array.from({ length: 8 }, runWorker))
  const dir = cacheDirOf(env)
  const expected = join(realpathSync(dir), SAMPLE_FILENAME)
  expect(results.every(result => result.path === expected)).toBe(true)
  expect(results.some(result => result.reused === false)).toBe(true)
  expect(readdirSync(dir)).toEqual([SAMPLE_FILENAME])
  expect(readFileSync(expected, 'utf8')).toBe(SAMPLE_CONTENT)
})

test.skipIf(process.platform === 'win32')('publisher allows dotfiles/stow symlinked cache dirs and targets', () => {
  const env = { XDG_CONFIG_HOME: join(scene.root, 'link-xdg') }
  const ctlDir = join(env.XDG_CONFIG_HOME, 'dsh-pi-ctl')
  const overlays = join(ctlDir, 'startup-overlays')
  const outside = join(scene.root, 'outside-cache')
  mkdirSync(ctlDir, { recursive: true, mode: 0o700 })
  chmodSync(ctlDir, 0o700)
  mkdirSync(outside, { mode: 0o700 })
  writeFileSync(join(outside, 'sentinel'), 'outside')
  symlinkSync(outside, overlays, 'dir')
  const linked = publishManagedOverlay(SAMPLE_FILENAME, SAMPLE_CONTENT, env)
  expect(linked.reused).toBe(false)
  expect(linked.path).toBe(join(realpathSync(outside), 'v1', SAMPLE_FILENAME))
  expect(readFileSync(linked.path, 'utf8')).toBe(SAMPLE_CONTENT)
  expect(readFileSync(join(outside, 'sentinel'), 'utf8')).toBe('outside')

  const fileEnv = { XDG_CONFIG_HOME: join(scene.root, 'file-xdg') }
  const fileDir = cacheDirOf(fileEnv)
  mkdirSync(fileDir, { recursive: true, mode: 0o700 })
  for (const dir of [join(fileDir, '..', '..'), join(fileDir, '..'), fileDir]) chmodSync(dir, 0o700)
  const outsideFile = join(scene.root, 'outside-file.json')
  writeFileSync(outsideFile, SAMPLE_CONTENT, { mode: 0o600 })
  chmodSync(outsideFile, 0o644)
  const target = join(realpathSync(fileDir), SAMPLE_FILENAME)
  symlinkSync(outsideFile, target)
  expect(publishManagedOverlay(SAMPLE_FILENAME, SAMPLE_CONTENT, fileEnv)).toEqual({ path: target, reused: true })
  expect(lstatSync(target).isSymbolicLink()).toBe(true)
  expect(readFileSync(outsideFile, 'utf8')).toBe(SAMPLE_CONTENT)

  writeFileSync(outsideFile, 'outside wrong', { mode: 0o644 })
  expect(publishManagedOverlay(SAMPLE_FILENAME, SAMPLE_CONTENT, fileEnv)).toEqual({ path: target, reused: false })
  expect(lstatSync(target).isSymbolicLink()).toBe(false)
  expect(readFileSync(target, 'utf8')).toBe(SAMPLE_CONTENT)
  expect(readFileSync(outsideFile, 'utf8')).toBe('outside wrong')
  expect(readdirSync(fileDir)).toEqual([SAMPLE_FILENAME])
})

test.skipIf(process.platform === 'win32')('publisher allows 0755 caches and 0644 files but rejects group/world-writable v1', () => {
  const allowedEnv = { XDG_CONFIG_HOME: join(scene.root, 'mode-allowed-xdg') }
  const allowedCtl = join(allowedEnv.XDG_CONFIG_HOME, 'dsh-pi-ctl')
  mkdirSync(allowedCtl, { recursive: true, mode: 0o755 })
  chmodSync(allowedCtl, 0o755)
  const published = publishManagedOverlay(SAMPLE_FILENAME, SAMPLE_CONTENT, allowedEnv)
  expect(published.reused).toBe(false)
  expect(statSync(allowedCtl).mode & 0o777).toBe(0o755)
  expect(statSync(published.path).mode & 0o777).toBe(0o600)
  expect(statSync(join(allowedCtl, 'startup-overlays')).mode & 0o777).toBe(0o700)
  expect(statSync(join(allowedCtl, 'startup-overlays', 'v1')).mode & 0o777).toBe(0o700)
  chmodSync(published.path, 0o644)
  expect(publishManagedOverlay(SAMPLE_FILENAME, SAMPLE_CONTENT, allowedEnv)).toEqual({ path: published.path, reused: true })
  expect(readFileSync(published.path, 'utf8')).toBe(SAMPLE_CONTENT)
  const cacheDir = cacheDirOf(allowedEnv)
  for (const dir of [join(cacheDir, '..', '..'), join(cacheDir, '..'), cacheDir]) chmodSync(dir, 0o755)
  expect(publishManagedOverlay(SAMPLE_FILENAME, SAMPLE_CONTENT, allowedEnv)).toEqual({ path: published.path, reused: true })
  chmodSync(published.path, 0o664)
  const healed = publishManagedOverlay(SAMPLE_FILENAME, SAMPLE_CONTENT, allowedEnv)
  expect(healed).toEqual({ path: published.path, reused: false })
  expect(statSync(published.path).mode & 0o777).toBe(0o600)
  expect(readFileSync(published.path, 'utf8')).toBe(SAMPLE_CONTENT)

  for (const mode of [0o775, 0o777]) {
    const unsafeEnv = { XDG_CONFIG_HOME: join(scene.root, `mode-${mode.toString(8)}-xdg`) }
    const unsafeDir = cacheDirOf(unsafeEnv)
    mkdirSync(unsafeDir, { recursive: true, mode })
    chmodSync(unsafeDir, mode)
    expect(() => publishManagedOverlay(SAMPLE_FILENAME, SAMPLE_CONTENT, unsafeEnv)).toThrowError(FastLaunchCacheError)
    expect(() => publishManagedOverlay(SAMPLE_FILENAME, SAMPLE_CONTENT, unsafeEnv)).toThrowError('unsafe managed overlay cache permissions')
    expect(readdirSync(unsafeDir)).toEqual([])
  }
})

test('publisher atomically overwrites mismatched or corrupted cache bytes to self-heal', () => {
  const env = { XDG_CONFIG_HOME: join(scene.root, 'heal-xdg') }
  const first = publishManagedOverlay(SAMPLE_FILENAME, SAMPLE_CONTENT, env)
  for (const corrupted of ['X' + SAMPLE_CONTENT.slice(1), 'corrupt']) {
    writeFileSync(first.path, corrupted, { mode: 0o644 })
    const healed = publishManagedOverlay(SAMPLE_FILENAME, SAMPLE_CONTENT, env)
    expect(healed).toEqual({ path: first.path, reused: false })
    expect(readFileSync(first.path, 'utf8')).toBe(SAMPLE_CONTENT)
    expect(readdirSync(dirname(first.path))).toEqual([SAMPLE_FILENAME])
  }
})

test.skipIf(process.platform === 'win32' || typeof process.getuid !== 'function' || process.getuid() === 0)('publisher self-heals unreadable target cache files by atomic rename', () => {
  const env = { XDG_CONFIG_HOME: join(scene.root, 'unreadable-target-xdg') }
  const first = publishManagedOverlay(SAMPLE_FILENAME, SAMPLE_CONTENT, env)
  chmodSync(first.path, 0o000)
  const healed = publishManagedOverlay(SAMPLE_FILENAME, SAMPLE_CONTENT, env)
  expect(healed).toEqual({ path: first.path, reused: false })
  expect(readFileSync(first.path, 'utf8')).toBe(SAMPLE_CONTENT)
  expect(statSync(first.path).mode & 0o777).toBe(0o600)
  expect(readdirSync(dirname(first.path))).toEqual([SAMPLE_FILENAME])
})

test.skipIf(process.platform === 'win32' || typeof process.getuid !== 'function' || process.getuid() === 0)('cache failures preserve sanitized errno diagnostics without paths or args', async () => {
  const cacheDir = cacheDirOf(scene.env)
  mkdirSync(cacheDir, { recursive: true, mode: 0o700 })
  chmodSync(cacheDir, 0o500)
  try {
    const { result, stderr } = await prepare(scene, {
      route: { prefix: [], entry: 'tui', args: ['--patch', 'secret-user.yml', '--session', 'secret-session'], implicit: false },
    })
    expect(result.kind).toBe('full')
    expect(stderr).toBe('dsh-pi-ctl: fast startup unavailable (cache:eacces); continuing with full launch.\n')
    expect(stderr).not.toMatch(/secret|\.ctl-test|chosen/)
  } finally {
    chmodSync(cacheDir, 0o700)
  }
})

const ptyOsEligible = process.platform === 'darwin' || process.platform === 'linux'

function runCliPty(target, args, extra = {}) {
  return runInPty([process.execPath, resolve('dist/cli.js'), ...args], {
    env: ptyEnv(target, extra),
    cwd: target.root,
    timeout: 30_000,
  })
}

test.runIf(ptyOsEligible)('real CLI in a real PTY inserts the managed overlay, preserves argv/PID and reuses the cache', { timeout: 60_000 }, () => {
  scene.close()
  scene = fastScene()
  const expectedOverlay = join(cacheDirOf(scene.env), SAMPLE_FILENAME)
  for (const [args, expectedArgs] of [
    [['--config', scene.config], ['--profile', scene.profile, '--patch', expectedOverlay]],
    [['--config', scene.config, '-c'], ['--profile', scene.profile, '--patch', expectedOverlay, '-c']],
    [['--config', scene.config, 'tui', '--patch', 'u1.yml', '--patch=u2 世界.yml', '--session', 'abc'],
      ['--profile', scene.profile, '--patch', expectedOverlay, '--patch', 'u1.yml', '--patch=u2 世界.yml', '--session', 'abc']],
  ]) {
    const result = runCliPty(scene, args)
    expect(result.timedOut, result.stderr).toBe(false)
    expect(result.status, result.stderr + result.stdout).toBe(7)
    expect(result.stderr).toBe('')
    const record = JSON.parse(result.stdout.trim())
    expect(record).toMatchObject({ argv: expectedArgs, pid: result.pid, home: scene.dshHome, tty: [true, true, true] })
    expect(existsSync(expectedOverlay)).toBe(true)
    expect(realpathSync(expectedOverlay)).toBe(expectedOverlay)
    expect(readFileSync(expectedOverlay, 'utf8')).toBe(SAMPLE_CONTENT)
    expect(existsSync(join(dirname(scene.config), 'startup-overlays'))).toBe(false)
  }
  const trace = traceOf(scene)
  expect(trace).toHaveLength(3)
  expect(trace[2].input.userOverlayPaths).toEqual([
    join(scene.root, 'u1.yml'),
    join(scene.root, 'u2 世界.yml'),
  ])
  expect(launchesOf(scene)).toHaveLength(3)
})

test.runIf(ptyOsEligible)('real CLI --no-fast in a real PTY bypasses cache and helper IO and forwards exact argv', { timeout: 60_000 }, () => {
  scene.close()
  scene = fastScene()
  const base = ['--profile', scene.profile, '--patch', 'u1.yml', '--session', 'abc']
  const result = runCliPty(scene, ['--config', scene.config, '--no-fast', 'tui', '--patch', 'u1.yml', '--session', 'abc'])
  expect(result.timedOut, result.stderr).toBe(false)
  expect(result.status, result.stderr + result.stdout).toBe(7)
  expect(result.stderr).toBe('')
  expect(JSON.parse(result.stdout.trim())).toMatchObject({ argv: base, pid: result.pid, home: scene.dshHome })
  expect(traceOf(scene)).toEqual([])
  expect(existsSync(join(scene.env.XDG_CONFIG_HOME, 'dsh-pi-ctl', 'startup-overlays'))).toBe(false)

  const outside = join(scene.root, 'outside-cache')
  const ctlDir = join(scene.env.XDG_CONFIG_HOME, 'dsh-pi-ctl')
  mkdirSync(ctlDir, { recursive: true, mode: 0o700 })
  chmodSync(ctlDir, 0o700)
  mkdirSync(outside, { mode: 0o700 })
  symlinkSync(outside, join(ctlDir, 'startup-overlays'), 'dir')
  const bypass = runCliPty(scene, ['--config', scene.config, '--no-fast', 'tui', '--patch', 'u1.yml', '--session', 'abc'])
  expect(bypass.status, bypass.stderr + bypass.stdout).toBe(7)
  expect(bypass.stderr).toBe('')
  expect(JSON.parse(bypass.stdout.trim()).argv).toEqual(base)
  expect(traceOf(scene)).toEqual([])
  expect(readdirSync(outside)).toEqual([])
})

test.runIf(ptyOsEligible)('real CLI keeps non-fast TUI args on the full launch path in a real PTY', { timeout: 60_000 }, () => {
  scene.close()
  scene = fastScene()
  for (const [args, forwarded] of [
    [['tui', '--help'], ['--help']],
    [['tui', '--dump-config'], ['--dump-config']],
    [['tui', '--session', 'abc', '--patch', 'late.yml'], ['--session', 'abc', '--patch', 'late.yml']],
  ]) {
    const result = runCliPty(scene, ['--config', scene.config, ...args])
    expect(result.timedOut, result.stderr).toBe(false)
    expect(result.status, result.stderr + result.stdout).toBe(7)
    expect(result.stderr).toBe('')
    expect(JSON.parse(result.stdout.trim()).argv).toEqual(['--profile', scene.profile, ...forwarded])
  }
  expect(traceOf(scene)).toEqual([])
  expect(existsSync(cacheDirOf(scene.env))).toBe(false)
})

test.runIf(ptyOsEligible)('real CLI PTY cache failure prints one secret-free diagnostic and falls through once', { timeout: 60_000 }, () => {
  scene.close()
  scene = fastScene()
  const v1 = cacheDirOf(scene.env)
  mkdirSync(dirname(v1), { recursive: true, mode: 0o700 })
  writeFileSync(v1, 'not a directory')
  const result = runCliPty(scene, ['--config', scene.config, 'tui', '--patch', 'private-user.yml', '--session', 'secret-session'])
  expect(result.timedOut, result.stderr).toBe(false)
  expect(result.status, result.stderr + result.stdout).toBe(7)
  expect(result.stderr).toBe('dsh-pi-ctl: fast startup unavailable (cache:eexist); continuing with full launch.\n')
  expect(result.stderr).not.toMatch(/private-user|secret-session|\.ctl-test|chosen/)
  expect(JSON.parse(result.stdout.trim()).argv).toEqual([
    '--profile', scene.profile, '--patch', 'private-user.yml', '--session', 'secret-session',
  ])
  expect(launchesOf(scene)).toHaveLength(1)
  expect(traceOf(scene)).toHaveLength(1)
  expect(readFileSync(v1, 'utf8')).toBe('not a directory')
})

test('real CLI outside a TTY stays full with zero overlay on every platform', () => {
  for (const args of [['tui', '-c'], ['tui', '--patch', 'u1.yml']]) {
    const result = scene.run(['--config', scene.config, ...args])
    expect(result.status, result.stderr + result.stdout).toBe(7)
    expect(result.stderr).toBe('')
    const record = JSON.parse(result.stdout.trim())
    expect(record.argv).toEqual(['--profile', scene.profile, ...args.slice(1)])
    if (process.platform === 'win32') expect(record.pid).not.toBe(result.pid)
    else expect(record.pid).toBe(result.pid)
  }
  expect(traceOf(scene)).toEqual([])
  expect(existsSync(join(scene.env.XDG_CONFIG_HOME, 'dsh-pi-ctl', 'startup-overlays'))).toBe(false)
})
