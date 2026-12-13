import { afterEach, beforeEach, expect, test } from 'vitest'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { consumer } from './support/consumer.mjs'
import { formatResult } from '../dist/output.js'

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
import {readFileSync} from 'node:fs'
const data = JSON.parse(readFileSync(${JSON.stringify(metadata)}, 'utf8'))
globalThis.fetch = async url => {
  if (process.env.FIXTURE_NETWORK === 'failed') throw new Error('network unavailable')
  if (url.includes('registry.npmjs.org')) {
    if (url.includes('dsh-pi-tui')) return Response.json(data.pack)
    return Response.json({ name: '@deepseek-ai/dsh', version: '${current}' })
  }
  if (url.includes('/v0.5.9/')) return Response.json(data.matrix)
  if (url.includes('/next-v0.6.0-rc.1/')) return Response.json(data.nextMatrix)
  if (url.includes('/v0.5.5/')) return new Response('', {status: 404})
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
  const result = run(['--json', 'install', '--check'])
  expect(result.status).toBe(0)
  expect(body(result).value).toMatchObject({ target: '0.5.5', historical: true, upgradeDshRecommended: true, recommendedDsh: current })
  expect(body(result).value.guidance.join('\n')).toContain('DSH ' + current)
  const rejected = run(['--profile', 'new', 'install'])
  expect(rejected.status).toBe(1)
  expect(body(rejected).code).toBe('CTL_HISTORICAL_REQUIRES_VERSION')
  const explicit = run(['--json', 'install', '0.5.5', '--check'])
  expect(explicit.status).toBe(0)
  expect(body(explicit).value.target).toBe('0.5.5')
  expect(installerCalls()).toEqual([])
})

test('unsupported or unlisted DSH, wrong requested version, and failed metadata never dispatch installation', () => {
  for (const dsh of ['0.2.2-rc.2', '0.2.2-rc.6']) {
    runtime(dsh)
    const result = run(['--json', 'upgrade', '--check'])
    expect(result.status).toBe(1)
    expect(body(result).value).toMatchObject({ compatible: false, target: null })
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
