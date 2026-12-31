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
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { delimiter, dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { spawn, spawnSync } from 'node:child_process'
import { consumer } from './support/consumer.mjs'
import { runInPty } from './support/pty.mjs'
import { loadConfig } from '../dist/config.js'
import { locateRuntime } from '../dist/discovery.js'
import { delegationArguments } from '../dist/delegation.js'
import {
  FastLaunchCacheError,
  QUALIFIED_DSH_VERSIONS,
  QUALIFIED_NODE_VERSIONS,
  QUALIFIED_PITUI_VERSIONS,
  managedOverlayCacheDir,
  parseLocalTuiFastArgs,
  prepareFastTuiLaunch,
  publishManagedOverlay,
} from '../dist/fast-launch.js'

const SAMPLE_CONTENT = JSON.stringify([{ id: 'row-a', name: '@fixture/row-a', disabled: true }]) + '\n'
const SAMPLE_SHA = createHash('sha256').update(SAMPLE_CONTENT, 'utf8').digest('hex')
const SAMPLE_FILENAME = 'v1-dsh-0.4.0-rc.2-pitui-0.8.0-' + SAMPLE_SHA + '.json'
const ELIGIBLE_HOST = { platform: 'linux', arch: 'x64', nodeVersion: '24.22.3' }
const RETAINED_HINT = 'dsh-pi-ctl: fast startup retained custom or user-patched rows; if a custom plugin fails to start, retry with: dsh-pi-ctl --no-fast (keeping your original arguments).\n'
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
    dshVersion: '0.4.0-rc.2',
    pituiVersion: '0.8.0',
    filename: 'v1-dsh-0.4.0-rc.2-pitui-0.8.0-' + sha256 + '.json',
    sha256,
    content,
    entries: [{ id: 'row-a', name: '@fixture/row-a', disabled: true }],
    retainedUnknownIds: mode.retainedUnknownIds ?? [],
    protectedUserTouchedIds: mode.protectedUserTouchedIds ?? [],
  }
  return { ...result, ...(mode.override ?? {}) }
}
`

function fastScene() {
  const scene = consumer()
  const trace = join(scene.root, 'fast-trace.jsonl')
  const launchTrace = join(scene.root, 'launch.jsonl')
  const modePath = join(scene.root, 'projection-mode.json')
  writeFileSync(scene.anchor, JSON.stringify({ ...JSON.parse(readFileSync(scene.anchor, 'utf8')), version: '0.4.0-rc.2' }))
  const profilePkgPath = join(scene.profileDir, 'package.json')
  writeFileSync(profilePkgPath, JSON.stringify({
    ...JSON.parse(readFileSync(profilePkgPath, 'utf8')),
    dependencies: { '@xmoon76/dsh-pi-tui': '0.8.0' },
  }))
  const sdkManifestPath = join(scene.sdkDir, 'package.json')
  const pkg = JSON.parse(readFileSync(sdkManifestPath, 'utf8'))
  writeFileSync(sdkManifestPath, JSON.stringify({
    ...pkg,
    version: '0.8.0',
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
  expect(QUALIFIED_DSH_VERSIONS.has('0.4.0-rc.2')).toBe(true)
  expect(QUALIFIED_PITUI_VERSIONS.has('0.8.0')).toBe(true)
  expect(QUALIFIED_NODE_VERSIONS.has('24.22.3')).toBe(true)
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

test('prepareFastTuiLaunch uses the real host facts and stays full silently when unqualified', async () => {
  const eligible = QUALIFIED_NODE_VERSIONS.has(process.versions.node)
    && (process.platform === 'darwin' || (process.platform === 'linux' && process.arch === 'x64'))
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
  if (eligible) expect(result.kind).toBe('fast')
  else {
    expect(result.kind).toBe('full')
    expect(existsSync(cacheDirOf(scene.env))).toBe(false)
    expect(traceOf(scene)).toEqual([])
  }
})

test.skipIf(process.platform === 'win32')('launcher Node authority decides fast qualification without dsh_anchor in both directions', async () => {
  const originalPath = process.env.PATH
  const fakeDir = join(scene.root, 'fake-node-bin')
  mkdirSync(fakeDir)
  const fakeNode = join(fakeDir, 'node')
  try {
    process.env.PATH = fakeDir + delimiter + (originalPath ?? '')
    writeFileSync(fakeNode, '#!/bin/sh\nprintf \'%s\\n\' "26.13.1"\n', { mode: 0o755 })
    chmodSync(fakeNode, 0o755)
    const unqualifiedEnv = { ...scene.env, XDG_CONFIG_HOME: join(scene.root, 'xdg-26') }
    const unqualified = await prepare(scene, {
      config: { ...scene.selected, dshAnchor: undefined },
      nodeVersion: undefined,
      env: unqualifiedEnv,
    })
    expect(unqualified.result.kind).toBe('full')
    expect(unqualified.stderr).toBe('')
    expect(traceOf(scene)).toEqual([])
    expect(existsSync(cacheDirOf(unqualifiedEnv))).toBe(false)

    writeFileSync(fakeNode, '#!/bin/sh\nprintf \'%s\\n\' "24.22.3"\n', { mode: 0o755 })
    chmodSync(fakeNode, 0o755)
    const qualifiedEnv = { ...scene.env, XDG_CONFIG_HOME: join(scene.root, 'xdg-24') }
    const qualified = await prepare(scene, {
      config: { ...scene.selected, dshAnchor: undefined },
      nodeVersion: undefined,
      env: qualifiedEnv,
    })
    expect(qualified.result.kind).toBe('fast')
    expect(qualified.stderr).toBe('')
    expect(traceOf(scene)).toHaveLength(1)
    expect(existsSync(cacheDirOf(qualifiedEnv))).toBe(true)
  } finally {
    process.env.PATH = originalPath
  }
})

test.skipIf(process.platform === 'win32')('CTL Node differing from the actual launcher Node follows the launcher authority', () => {
  const fakeDir = join(scene.root, 'fake-node-bin')
  mkdirSync(fakeDir)
  const fakeNode = join(fakeDir, 'node')
  writeFileSync(fakeNode, '#!/bin/sh\nprintf \'%s\\n\' "24.22.3"\n', { mode: 0o755 })
  chmodSync(fakeNode, 0o755)
  const preload = join(scene.root, 'force-ctl-node.mjs')
  writeFileSync(preload, 'Object.defineProperty(process.versions, "node", { value: "26.13.1", enumerable: true, configurable: true })\n')
  const worker = join(scene.root, 'prepare-worker.mjs')
  writeFileSync(worker, `import { readFileSync } from 'node:fs'
import { prepareFastTuiLaunch } from ${JSON.stringify(pathToFileURL(resolve('dist/fast-launch.js')).href)}
const input = JSON.parse(readFileSync(process.argv[2], 'utf8'))
const stderr = []
const result = await prepareFastTuiLaunch({ ...input, writeStderr: text => stderr.push(text) })
process.stdout.write(JSON.stringify({ kind: result.kind, stderr }))
`)
  const env = { ...scene.env, XDG_CONFIG_HOME: join(scene.root, 'child-xdg') }
  const request = join(scene.root, 'prepare-request.json')
  writeFileSync(request, JSON.stringify({
    route: { prefix: [], entry: 'tui', args: [], implicit: true },
    config: { ...scene.selected, dshAnchor: undefined },
    target: { kind: 'local' },
    runtime: scene.runtime,
    env,
    cwd: scene.root,
    isTTY: true,
    platform: 'linux',
    arch: 'x64',
  }))
  const childEnv = {
    ...Object.fromEntries(Object.entries(scene.env).filter(([, value]) => value !== undefined)),
    PATH: fakeDir + delimiter + (process.env.PATH ?? ''),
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

test('platform, arch, Node, DSH and PiTUI version gates fall back silently without projection or cache', async () => {
  const cases = [
    ['windows', { platform: 'win32', arch: 'x64' }],
    ['linux arm64', { platform: 'linux', arch: 'arm64' }],
    ['freebsd', { platform: 'freebsd', arch: 'x64' }],
    ['node 26', { nodeVersion: '26.13.1' }],
    ['node 24 patch', { nodeVersion: '24.21.0' }],
    ['non-tty', { isTTY: false }],
    ['DSH mismatch', { runtime: { ...scene.runtime, dshVersion: '0.4.0-rc.1' } }],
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
    ['pitui version', pkg => { pkg.version = '0.7.9' }],
    ['missing fast capability', pkg => { delete pkg.dshPiTuiInternalCapabilities.supervisorFastOverlay }],
    ['missing handoff capability', pkg => { pkg.dshPiTuiInternalCapabilities.osc7577ManagedOverlayHandoff = 0 }],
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
})

test('profile dependency specs must be release ranges and DSH must not be a source dependency', async () => {
  const profilePkg = JSON.parse(readFileSync(scene.profilePkgPath, 'utf8'))
  for (const spec of ['file:../pitui', 'link:../pitui', 'workspace:*', 'portal:../x', 'patch:x', 'git+https://example.invalid/x.git', 'git+ssh://example.invalid/x', 'https://example.invalid/x.tgz', 'github:user/repo', 'npm:other@1.0.0', './local', '../local', '/absolute', '~/local', '', '   ', 'latest', 'not-a-range']) {
    writeFileSync(scene.profilePkgPath, JSON.stringify({ ...profilePkg, dependencies: { '@xmoon76/dsh-pi-tui': spec } }))
    const { result, stderr } = await prepare(scene)
    expect(result.kind, spec).toBe('full')
    expect(stderr, spec).toBe('')
  }
  writeFileSync(scene.profilePkgPath, JSON.stringify({ ...profilePkg, dependencies: {} }))
  expect((await prepare(scene)).result.kind).toBe('full')
  for (const spec of ['0.8.0', '^0.8.0', '>=0.8.0 <0.9.0']) {
    writeFileSync(scene.profilePkgPath, JSON.stringify({ ...profilePkg, dependencies: { '@xmoon76/dsh-pi-tui': spec } }))
    const { result, stderr } = await prepare(scene)
    expect(result.kind, spec).toBe('fast')
    expect(stderr, spec).toBe('')
  }
  expect(traceOf(scene)).toHaveLength(3)
  const dshPkg = JSON.parse(readFileSync(scene.runtime.dshAnchor, 'utf8'))
  for (const spec of ['workspace:*', 'file:../dsh', 'link:../dsh', 'portal:../dsh', 'patch:../dsh.patch']) {
    writeFileSync(scene.runtime.dshAnchor, JSON.stringify({ ...dshPkg, dependencies: { '@deepseek-ai/dsh-base': spec } }))
    const { result, stderr } = await prepare(scene)
    expect(result.kind, spec).toBe('full')
    expect(stderr, spec).toBe('')
  }
  expect(traceOf(scene)).toHaveLength(3)
})

test.skipIf(process.platform === 'win32')('outside-profile PiTUI symlink falls back silently without projection or cache', async () => {
  const external = join(scene.root, 'external-pitui')
  renameSync(scene.sdkDir, external)
  symlinkSync(external, scene.sdkDir, 'dir')
  const outsideProfile = await prepare(scene)
  expect(outsideProfile.result.kind).toBe('full')
  expect(outsideProfile.stderr).toBe('')
  expect(traceOf(scene)).toEqual([])
  expect(existsSync(cacheDirOf(scene.env))).toBe(false)
})

test.skipIf(process.platform === 'win32')('outside-package supervisor-overlay symlink fails closed with a secret-free diagnostic', async () => {
  const target = join(scene.sdkDir, 'supervisor-overlay.mjs')
  const outside = join(scene.root, 'outside-overlay.mjs')
  renameSync(target, outside)
  symlinkSync(outside, target)
  const outsidePackage = await prepare(scene, {
    route: { prefix: [], entry: 'tui', args: ['--patch', 'secret-user-path.yml'], implicit: false },
  })
  expect(outsidePackage.result.kind).toBe('full')
  expect(outsidePackage.stderr).toBe('dsh-pi-ctl: fast startup unavailable (helper-import); continuing with full launch.\n')
  expect(outsidePackage.stderr).not.toContain(scene.root)
  expect(outsidePackage.stderr).not.toContain('secret-user-path')
  expect(traceOf(scene)).toEqual([])
  expect(existsSync(cacheDirOf(scene.env))).toBe(false)
})

test('missing export and invalid helper exports emit one secret-free helper-import diagnostic', async () => {
  const packagePath = join(scene.sdkDir, 'package.json')
  const originalPackage = readFileSync(packagePath, 'utf8')
  const pkg = JSON.parse(originalPackage)
  delete pkg.exports['./supervisor-overlay']
  writeFileSync(packagePath, JSON.stringify(pkg))
  const missingExport = await prepare(scene, { route: { prefix: [], entry: 'tui', args: ['--patch', 'secret.yml'], implicit: false } })
  expect(missingExport.result.kind).toBe('full')
  expect(missingExport.stderr).toBe('dsh-pi-ctl: fast startup unavailable (helper-import); continuing with full launch.\n')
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

test('projection errors and invalid projection outputs emit one secret-free diagnostic and fall back', async () => {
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
    { schemaVersion: 2 },
    { dshVersion: '0.4.0-rc.1' },
    { pituiVersion: '0.7.9' },
    { sha256: 'ABC' },
    { sha256: '0'.repeat(64) },
    { content: '' },
    { content: 'a'.repeat(512 * 1024 + 1) },
    { filename: 'v1-dsh-0.4.0-rc.2-pitui-0.8.0-' + '0'.repeat(64) + '.json' },
    { retainedUnknownIds: 'none' },
    { protectedUserTouchedIds: null },
    { kind: 'other' },
  ]
  for (const override of overrides) {
    writeFileSync(scene.modePath, JSON.stringify({ override }))
    const { result, stderr } = await prepare(scene)
    expect(result.kind, JSON.stringify(override).slice(0, 80)).toBe('full')
    expect(stderr, JSON.stringify(override).slice(0, 80)).toBe('dsh-pi-ctl: fast startup unavailable (overlay-validation); continuing with full launch.\n')
    expect(existsSync(cacheDirOf(scene.env))).toBe(false)
  }
  writeFileSync(scene.modePath, '{"raw":null}')
  const nullResult = await prepare(scene)
  expect(nullResult.result.kind).toBe('full')
  expect(nullResult.stderr).toBe('dsh-pi-ctl: fast startup unavailable (overlay-validation); continuing with full launch.\n')
})

test('retained unknown or user-touched rows emit exactly one upfront --no-fast hint without leaking inputs', async () => {
  writeFileSync(scene.modePath, JSON.stringify({ retainedUnknownIds: ['custom-row'], protectedUserTouchedIds: [] }))
  const sensitiveRoute = { prefix: [], entry: 'tui', args: ['--patch', 'secret-user.yml', '--session', 'secret-session'], implicit: false }
  const unknown = await prepare(scene, { route: sensitiveRoute })
  expect(unknown.result.kind).toBe('fast')
  expect(unknown.stderr).toBe(RETAINED_HINT)
  expect(unknown.stderr).not.toMatch(/secret|\.ctl-test|chosen|0\.4\.0-rc\.2/)

  const firstPath = unknown.result.overlayPath
  rmSync(join(scene.env.XDG_CONFIG_HOME, 'dsh-pi-ctl', 'startup-overlays'), { recursive: true })
  writeFileSync(scene.modePath, JSON.stringify({ retainedUnknownIds: [], protectedUserTouchedIds: ['patched-row'] }))
  const touched = await prepare(scene)
  expect(touched.result.kind).toBe('fast')
  expect(touched.stderr).toBe(RETAINED_HINT)
  expect(touched.result.overlayPath).toBe(firstPath)

  rmSync(join(scene.env.XDG_CONFIG_HOME, 'dsh-pi-ctl', 'startup-overlays'), { recursive: true })
  writeFileSync(scene.modePath, JSON.stringify({ retainedUnknownIds: ['a'], protectedUserTouchedIds: ['b'] }))
  const both = await prepare(scene)
  expect(both.result.kind).toBe('fast')
  expect(both.stderr).toBe(RETAINED_HINT)
  expect(both.stderr.split('\n').filter(Boolean)).toHaveLength(1)

  rmSync(join(scene.env.XDG_CONFIG_HOME, 'dsh-pi-ctl', 'startup-overlays'), { recursive: true })
  writeFileSync(scene.modePath, JSON.stringify({ retainedUnknownIds: [], protectedUserTouchedIds: [] }))
  const clean = await prepare(scene)
  expect(clean.result.kind).toBe('fast')
  expect(clean.stderr).toBe('')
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

test.skipIf(process.platform === 'win32')('publisher fails closed on symlinked cache dirs and target files without clobbering', () => {
  const env = { XDG_CONFIG_HOME: join(scene.root, 'link-xdg') }
  const ctlDir = join(env.XDG_CONFIG_HOME, 'dsh-pi-ctl')
  const overlays = join(ctlDir, 'startup-overlays')
  const outside = join(scene.root, 'outside-cache')
  mkdirSync(ctlDir, { recursive: true, mode: 0o700 })
  chmodSync(ctlDir, 0o700)
  mkdirSync(outside, { mode: 0o700 })
  writeFileSync(join(outside, 'sentinel'), 'outside')
  symlinkSync(outside, overlays, 'dir')
  expect(() => publishManagedOverlay(SAMPLE_FILENAME, SAMPLE_CONTENT, env)).toThrowError(FastLaunchCacheError)
  expect(() => publishManagedOverlay(SAMPLE_FILENAME, SAMPLE_CONTENT, env)).toThrowError('managed overlay cache directory is not a regular directory')
  expect(readdirSync(outside).sort()).toEqual(['sentinel'])
  expect(lstatSync(overlays).isSymbolicLink()).toBe(true)

  const fileEnv = { XDG_CONFIG_HOME: join(scene.root, 'file-xdg') }
  const fileDir = cacheDirOf(fileEnv)
  mkdirSync(fileDir, { recursive: true, mode: 0o700 })
  for (const dir of [join(fileDir, '..', '..'), join(fileDir, '..'), fileDir]) chmodSync(dir, 0o700)
  const outsideFile = join(scene.root, 'outside-file.json')
  writeFileSync(outsideFile, SAMPLE_CONTENT, { mode: 0o600 })
  const target = join(fileDir, SAMPLE_FILENAME)
  symlinkSync(outsideFile, target)
  expect(() => publishManagedOverlay(SAMPLE_FILENAME, SAMPLE_CONTENT, fileEnv)).toThrowError('managed overlay cache conflict')
  expect(lstatSync(target).isSymbolicLink()).toBe(true)
  expect(readFileSync(outsideFile, 'utf8')).toBe(SAMPLE_CONTENT)
  expect(readdirSync(fileDir)).toEqual([SAMPLE_FILENAME])
})

test.skipIf(process.platform === 'win32')('publisher fails closed on unsafe directory or file modes without clobbering', () => {
  const unsafeDirEnv = { XDG_CONFIG_HOME: join(scene.root, 'mode-xdg') }
  const ctlDir = join(unsafeDirEnv.XDG_CONFIG_HOME, 'dsh-pi-ctl')
  mkdirSync(ctlDir, { recursive: true, mode: 0o755 })
  chmodSync(ctlDir, 0o755)
  expect(() => publishManagedOverlay(SAMPLE_FILENAME, SAMPLE_CONTENT, unsafeDirEnv)).toThrowError('unsafe managed overlay cache permissions')
  expect(existsSync(join(ctlDir, 'startup-overlays'))).toBe(false)

  const fileEnv = { XDG_CONFIG_HOME: join(scene.root, 'mode-file-xdg') }
  const fileDir = cacheDirOf(fileEnv)
  mkdirSync(fileDir, { recursive: true, mode: 0o700 })
  for (const dir of [join(fileDir, '..', '..'), join(fileDir, '..'), fileDir]) chmodSync(dir, 0o700)
  const target = join(fileDir, SAMPLE_FILENAME)
  writeFileSync(target, SAMPLE_CONTENT, { mode: 0o644 })
  chmodSync(target, 0o644)
  expect(() => publishManagedOverlay(SAMPLE_FILENAME, SAMPLE_CONTENT, fileEnv)).toThrowError('managed overlay cache conflict')
  expect(readFileSync(target, 'utf8')).toBe(SAMPLE_CONTENT)
  expect(readdirSync(fileDir)).toEqual([SAMPLE_FILENAME])
})

test('publisher rejects pre-existing mismatched bytes without overwriting', () => {
  const env = { XDG_CONFIG_HOME: join(scene.root, 'conflict-xdg') }
  const first = publishManagedOverlay(SAMPLE_FILENAME, SAMPLE_CONTENT, env)
  const mutated = 'X' + SAMPLE_CONTENT.slice(1)
  writeFileSync(first.path, mutated)
  expect(() => publishManagedOverlay(SAMPLE_FILENAME, SAMPLE_CONTENT, env)).toThrowError('managed overlay cache conflict')
  expect(readFileSync(first.path, 'utf8')).toBe(mutated)
  expect(readdirSync(dirname(first.path))).toEqual([SAMPLE_FILENAME])
})

test('all eligible node versions and qualified release constants match the frozen contract', () => {
  expect([...QUALIFIED_DSH_VERSIONS]).toEqual(['0.4.0-rc.2'])
  expect([...QUALIFIED_PITUI_VERSIONS]).toEqual(['0.8.0'])
  expect([...QUALIFIED_NODE_VERSIONS]).toEqual(['24.22.3'])
})

const ptyOsEligible = process.platform === 'darwin' || (process.platform === 'linux' && process.arch === 'x64')
const ptyNodeEligible = process.versions.node === '24.22.3'

function runCliPty(target, args, extra = {}) {
  return runInPty([process.execPath, resolve('dist/cli.js'), ...args], {
    env: ptyEnv(target, extra),
    cwd: target.root,
    timeout: 30_000,
  })
}

test.runIf(ptyOsEligible && ptyNodeEligible)('real CLI in a real PTY inserts the managed overlay, preserves argv/PID and reuses the cache', { timeout: 60_000 }, () => {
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

test.runIf(ptyOsEligible && ptyNodeEligible)('real CLI --no-fast in a real PTY bypasses cache and helper IO and forwards exact argv', { timeout: 60_000 }, () => {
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

test.runIf(ptyOsEligible && ptyNodeEligible)('real CLI keeps non-fast TUI args on the full launch path in a real PTY', { timeout: 60_000 }, () => {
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

test.runIf(ptyOsEligible && ptyNodeEligible)('real CLI PTY cache failure prints one secret-free diagnostic and falls through once', { timeout: 60_000 }, () => {
  scene.close()
  scene = fastScene()
  const ctlDir = join(scene.env.XDG_CONFIG_HOME, 'dsh-pi-ctl')
  const outside = join(scene.root, 'outside-cache')
  mkdirSync(ctlDir, { recursive: true, mode: 0o700 })
  chmodSync(ctlDir, 0o700)
  mkdirSync(outside, { mode: 0o700 })
  writeFileSync(join(outside, 'sentinel'), 'outside')
  symlinkSync(outside, join(ctlDir, 'startup-overlays'), 'dir')
  const result = runCliPty(scene, ['--config', scene.config, 'tui', '--patch', 'private-user.yml', '--session', 'secret-session'])
  expect(result.timedOut, result.stderr).toBe(false)
  expect(result.status, result.stderr + result.stdout).toBe(7)
  expect(result.stderr).toBe('dsh-pi-ctl: fast startup unavailable (cache); continuing with full launch.\n')
  expect(result.stderr).not.toMatch(/private-user|secret-session|\.ctl-test|chosen/)
  expect(JSON.parse(result.stdout.trim()).argv).toEqual([
    '--profile', scene.profile, '--patch', 'private-user.yml', '--session', 'secret-session',
  ])
  expect(launchesOf(scene)).toHaveLength(1)
  expect(traceOf(scene)).toHaveLength(1)
  expect(readdirSync(outside).sort()).toEqual(['sentinel'])
})

test.runIf(ptyOsEligible && !ptyNodeEligible)('real CLI in a PTY stays full with zero overlay when Node is not qualified', { timeout: 60_000 }, () => {
  scene.close()
  scene = fastScene()
  const result = runCliPty(scene, ['--config', scene.config, 'tui', '-c'])
  expect(result.timedOut, result.stderr).toBe(false)
  expect(result.status, result.stderr + result.stdout).toBe(7)
  expect(result.stderr).toBe('')
  expect(JSON.parse(result.stdout.trim()).argv).toEqual(['--profile', scene.profile, '-c'])
  expect(traceOf(scene)).toEqual([])
  expect(existsSync(join(scene.env.XDG_CONFIG_HOME, 'dsh-pi-ctl', 'startup-overlays'))).toBe(false)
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
