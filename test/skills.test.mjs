import { afterEach, beforeEach, expect, test } from 'vitest'
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'

const bundled = resolve('skills/dsh-pi-ctl')
const marker = '.dsh-pi-ctl-install.json'
const actualVersion = JSON.parse(readFileSync('package.json', 'utf8')).version
let root, home, cwd, universal, claude, cli, env

function write(path, bytes, mode) {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, bytes)
  if (mode !== undefined) chmodSync(path, mode)
}

function run(args, status = 0, dir = cwd) {
  const result = spawnSync(process.execPath, [cli, ...args], { env, cwd: dir, timeout: 15_000 })
  if (result.error) throw result.error
  expect(result.status, `${args.join(' ')}: ${result.stderr}\n${result.stdout}`).toBe(status)
  return result
}

function result(args, status = 0, dir = cwd) {
  return JSON.parse(run(['--json', 'skills', ...args], status, dir).stdout.toString())
}

// Test actual file contents and executable mode, not the production digest.
function contents(dir, prefix = '') {
  return readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name)).flatMap(entry => {
    const path = join(dir, entry.name)
    const rel = prefix + entry.name
    if (rel === marker) return []
    if (entry.isDirectory()) return contents(path, rel + '/')
    return [[rel, readFileSync(path), Boolean(statSync(path).mode & 0o111)]]
  })
}

function copiedPackage() {
  const pkg = join(root, 'candidate')
  mkdirSync(pkg)
  for (const path of ['dist', 'skills', 'package.json']) cpSync(resolve(path), join(pkg, path), { recursive: true })
  symlinkSync(resolve('node_modules'), join(pkg, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir')
  cli = join(pkg, 'dist/cli.js')
  return { pkg, skill: join(pkg, 'skills/dsh-pi-ctl') }
}

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'dsh-pi-ctl-skills-')))
  home = join(root, 'home')
  cwd = join(root, 'outside-project')
  mkdirSync(home); mkdirSync(cwd)
  universal = join(home, '.agents/skills/dsh-pi-ctl')
  claude = join(home, '.claude/skills/dsh-pi-ctl')
  cli = resolve('dist/cli.js')
  env = { ...process.env, HOME: home, USERPROFILE: home, PATH: join(root, 'no-runtime'), XDG_CONFIG_HOME: join(home, '.config'), DSH_HOME: join(root, 'unavailable-dsh') }
  write(join(env.XDG_CONFIG_HOME, 'dsh-pi-ctl/config.toml'), 'invalid = [')
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

test('bundled skill help and raw entry are available without DSH or valid CLI configuration', () => {
  const help = run(['skills', '--help']).stdout.toString()
  for (const text of ['universal', 'claude-code', '--scope', '--dir', 'update']) expect(help).toContain(text)
  expect(run(['skills', 'show', '--help']).stdout.toString()).toContain('--files')
  const entry = readFileSync(join(bundled, 'SKILL.md'))
  expect(run(['--config', join(root, 'missing.toml'), 'skills', 'show']).stdout).toEqual(entry)
  expect(run(['skills', 'show', 'SKILL.md']).stdout).toEqual(entry)
  expect(result(['show']).value).toEqual({ path: 'SKILL.md', encoding: 'utf8', data: entry.toString() })
  expect(JSON.parse(run(['skills', 'show', '--files']).stdout.toString()).value.files).toContain('SKILL.md')
  expect(result([]).value.items.map(i => i.state)).toEqual(['not-installed', 'not-installed'])
  expect(readdirSync(home)).toEqual(['.config'])
})

test('shows, installs and synchronizes complete multi-file bundles without executing resources', () => {
  const { pkg, skill } = copiedPackage()
  const script = join(skill, 'scripts/check.sh')
  const guide = join(skill, 'references/nested/guide.md')
  const asset = Buffer.from([0, 255, 9, 128])
  write(script, '#!/bin/sh\ntouch "' + join(root, 'executed') + '"\n', 0o755)
  write(guide, '# Guide 世界\n')
  write(join(skill, 'references/retired.md'), 'old only')
  write(join(skill, 'assets/data.bin'), asset)
  const listed = result(['show', '--files']).value.files
  expect(listed).toEqual(contents(skill).map(([path]) => path).sort())
  expect(run(['skills', 'show', 'references/nested/guide.md']).stdout).toEqual(readFileSync(guide))
  expect(run(['skills', 'show', 'scripts/check.sh']).stdout).toEqual(readFileSync(script))
  expect(run(['skills', 'show', 'assets/data.bin']).stdout).toEqual(asset)
  expect(result(['show', 'assets/data.bin']).value).toEqual({ path: 'assets/data.bin', encoding: 'base64', data: asset.toString('base64') })
  expect(result(['show', 'references/nested/guide.md']).value.data).toBe(readFileSync(guide, 'utf8'))
  const outside = join(root, 'outside-secret')
  write(outside, 'not a bundled file')
  for (const path of [outside, '../package.json', './SKILL.md', 'references/../SKILL.md', 'references\\nested\\guide.md', 'references', 'missing.md', '']) {
    const read = run(['skills', 'show', path], 2)
    expect(read.stdout.length).toBe(0)
    expect(read.stderr.length).toBeGreaterThan(0)
  }
  result(['show', 'SKILL.md', '--files'], 2)
  result(['show', '--agent', 'universal'], 2)
  if (process.platform === 'win32') {
    const linked = join(root, 'linked-dir')
    write(join(linked, 'secret'), 'not a bundled file')
    symlinkSync(linked, join(skill, 'link'), 'junction')
  } else symlinkSync(outside, join(skill, 'link'))
  expect(run(['skills', 'show', 'link'], 4).stdout.length).toBe(0)
  result(['install', '--agent', 'universal'], 4)
  expect(existsSync(universal)).toBe(false)
  rmSync(join(skill, 'link'))
  const entry = readFileSync(join(skill, 'SKILL.md'))
  rmSync(join(skill, 'SKILL.md'))
  result(['show', '--files'], 4)
  write(join(skill, 'SKILL.md'), entry)
  result(['install', '--dir', dirname(skill)], 4)
  expect(result(['install', '--agent', 'universal']).value.items[0]).toMatchObject({ state: 'up-to-date', action: 'installed', installedVersion: actualVersion })
  expect(contents(universal)).toEqual(contents(skill))

  // Simulate a different installed CTL package (including a downgrade).
  const manifest = JSON.parse(readFileSync(join(pkg, 'package.json'), 'utf8'))
  const otherVersion = '0.0.9'
  write(join(pkg, 'package.json'), JSON.stringify({ ...manifest, version: otherVersion }))
  write(guide, '# Updated guide\n')
  chmodSync(script, 0o644)
  rmSync(join(skill, 'references/retired.md'))
  write(join(skill, 'references/new.md'), 'new')
  expect(result([]).value.items[0].state).toBe('outdated')
  expect(result(['install', '--agent', 'universal'], 1).value.items[0].state).toBe('outdated')
  const updated = result(['update']).value.items
  expect(updated[0]).toMatchObject({ state: 'up-to-date', action: 'updated', previousVersion: actualVersion, installedVersion: otherVersion })
  expect(updated[1]).toMatchObject({ state: 'not-installed', action: 'skipped' })
  expect(contents(universal)).toEqual(contents(skill))
  expect(existsSync(claude)).toBe(false)
  expect(existsSync(join(root, 'executed'))).toBe(false)
  const before = readFileSync(join(universal, marker))
  const ino = statSync(universal).ino
  write(join(pkg, 'package.json'), JSON.stringify({ ...manifest, version: '9.0.0' }))
  expect(result(['update']).value.items[0]).toMatchObject({ action: 'unchanged', state: 'up-to-date', installedVersion: otherVersion })
  expect(readFileSync(join(universal, marker))).toEqual(before)
  expect(statSync(universal).ino).toBe(ino)
})

test('requires explicit mutation targets outside a TTY and isolates user, project and custom scopes', () => {
  for (const args of [ ['install'], ['uninstall'], ['install', '--agent', 'codex'], ['install', '--dir', 'custom', '--scope', 'user'], ['install', '--dir', 'custom', '--agent', 'universal'], ['install', '--scope', 'global'], ['install', '--scope', 'project', '--agent', 'universal'] ]) result(args, 2)
  run(['skills', 'install'], 2)
  expect(result(['update']).value.items.every(i => i.action === 'skipped')).toBe(true)
  expect(result(['update', '--agent', 'universal'], 1).value.items[0].state).toBe('not-installed')
  expect(result(['uninstall', '--agent', 'universal']).value.items[0].action).toBe('unchanged')
  expect(readdirSync(home)).toEqual(['.config'])

  const project = join(root, 'project')
  const nested = join(project, 'src/deep')
  mkdirSync(nested, { recursive: true })
  write(join(project, '.git'), 'gitdir: linked-worktree')
  const projected = result(['install', '--scope', 'project', '--agent', 'universal'], 0, nested).value.items[0]
  expect(projected.path).toBe(join(project, '.agents/skills/dsh-pi-ctl'))
  expect(contents(projected.path)).toEqual(contents(bundled))
  expect(existsSync(universal)).toBe(false)
  expect(result(['install', '--agent', 'claude-code']).value.items[0].path).toBe(claude)
  expect(contents(claude)).toEqual(contents(bundled))
  expect(existsSync(universal)).toBe(false)
  const both = result(['install', '--agent', 'claude-code', '--agent', 'universal', '--agent', 'universal']).value.items
  expect(both.map(i => [i.agent, i.action])).toEqual([['universal', 'installed'], ['claude-code', 'unchanged']])
  expect(contents(universal)).toEqual(contents(bundled))
  const custom = result(['install', '--dir', '~/extra']).value.items[0]
  expect(custom).toMatchObject({ agent: 'custom', scope: 'custom', path: join(home, 'extra/dsh-pi-ctl') })
  expect(result(['update', '--dir', join(home, 'extra')]).value.items[0].action).toBe('unchanged')
  expect(result(['uninstall', '--dir', '~/extra']).value.items[0].action).toBe('uninstalled')
  // Keep even the erroneous absolute destination inside the isolated root.
  const escapedRoot = join(root, 'escaped-skills')
  const rooted = process.platform === 'win32' ? escapedRoot.slice(2) : escapedRoot
  const repeated = '~/' + rooted
  const expected = join(home, rooted.slice(1), 'dsh-pi-ctl')
  expect(result(['install', '--dir', repeated]).value.items[0]).toMatchObject({ path: expected, action: 'installed', state: 'up-to-date' })
  expect(contents(expected)).toEqual(contents(bundled))
  expect(existsSync(escapedRoot)).toBe(false)
  expect(result(['--dir', repeated]).value.items[0]).toMatchObject({ path: expected, state: 'up-to-date' })
  expect(result(['uninstall', '--dir', repeated]).value.items[0]).toMatchObject({ path: expected, action: 'uninstalled', state: 'not-installed' })
  expect(existsSync(expected)).toBe(false)
  expect(existsSync(escapedRoot)).toBe(false)
  const relative = result(['install', '--dir', 'relative-skills']).value.items[0]
  expect(relative.path).toBe(join(cwd, 'relative-skills/dsh-pi-ctl'))
  expect(contents(relative.path)).toEqual(contents(bundled))
})

test('deduplicates explicitly configured roots that resolve to the same real directory', () => {
  const shared = join(root, 'shared')
  mkdirSync(shared)
  for (const dir of [dirname(universal), dirname(claude)]) {
    mkdirSync(dirname(dir), { recursive: true })
    symlinkSync(shared, dir, process.platform === 'win32' ? 'junction' : 'dir')
  }
  const installed = result(['install', '--agent', 'universal', '--agent', 'claude-code']).value.items
  expect(installed).toHaveLength(1)
  expect(installed[0]).toMatchObject({ path: join(shared, 'dsh-pi-ctl'), action: 'installed' })
  expect(result([]).value.items).toHaveLength(1)
  expect(result(['update']).value.items[0].action).toBe('unchanged')
})

test('refuses to overwrite or uninstall locally modified skill contents and preserves neighboring skills', () => {
  result(['install', '--agent', 'universal'])
  const neighbor = join(dirname(universal), 'other/SKILL.md')
  write(neighbor, 'neighbor')
  const path = join(universal, 'SKILL.md')
  const original = readFileSync(path)
  const record = readFileSync(join(universal, marker))
  const rejectModified = (operations = ['update']) => {
    const before = contents(universal)
    expect(result([]).value.items[0].state).toBe('modified')
    for (const operation of operations) {
      expect(result([operation, '--agent', 'universal'], 1).value.items[0]).toMatchObject({ state: 'modified', action: 'failed' })
      expect(contents(universal)).toEqual(before)
      expect(readFileSync(join(universal, marker))).toEqual(record)
    }
  }
  write(path, 'user edited content')
  rejectModified(['install', 'update', 'uninstall'])
  write(path, original)
  write(join(universal, 'local-notes.md'), 'user notes')
  rejectModified()
  rmSync(join(universal, 'local-notes.md'))
  if (process.platform !== 'win32') {
    chmodSync(path, 0o755)
    rejectModified()
    chmodSync(path, 0o644)
  }
  rmSync(path)
  rejectModified()
  write(path, original)
  expect(result(['uninstall', '--agent', 'universal']).value.items[0]).toMatchObject({ action: 'uninstalled', state: 'not-installed' })
  expect(result(['uninstall', '--agent', 'universal']).value.items[0].action).toBe('unchanged')
  expect(readFileSync(neighbor, 'utf8')).toBe('neighbor')
  expect(readdirSync(dirname(universal))).toEqual(['other'])
})

test('does not claim unmanaged, damaged-record or linked skill directories', () => {
  mkdirSync(dirname(universal), { recursive: true })
  cpSync(bundled, universal, { recursive: true })
  const reject = (operations = ['update']) => {
    expect(result(['--agent', 'universal']).value.items[0].state).toBe('unmanaged')
    for (const op of operations) expect(result([op, '--agent', 'universal'], 1).value.items[0].action).toBe('failed')
  }
  reject(['install', 'update', 'uninstall'])
  expect(contents(universal)).toEqual(contents(bundled))
  write(join(universal, marker), '{broken')
  reject()
  expect(readFileSync(join(universal, marker), 'utf8')).toBe('{broken')
  write(join(universal, marker), JSON.stringify({ schema: 2, source: '@xmoon76/dsh-pi-ctl', version: actualVersion, digest: 'a'.repeat(64) }))
  reject()
  rmSync(universal, { recursive: true })
  const outside = join(root, 'outside-skill')
  write(join(outside, 'SKILL.md'), 'external sentinel')
  symlinkSync(outside, universal, process.platform === 'win32' ? 'junction' : 'dir')
  reject()
  expect(readFileSync(join(outside, 'SKILL.md'), 'utf8')).toBe('external sentinel')
  rmSync(universal)
  result(['install', '--agent', 'universal'])
  const recordPath = join(universal, marker)
  const valid = readFileSync(recordPath)
  const invalid = Buffer.from(valid)
  invalid[invalid.indexOf(Buffer.from(actualVersion))] = 255
  write(recordPath, invalid)
  reject()
  expect(readFileSync(recordPath)).toEqual(invalid)
  write(recordPath, valid)
  if (process.platform === 'win32') symlinkSync(outside, join(universal, 'external'), 'junction')
  else symlinkSync(join(outside, 'SKILL.md'), join(universal, 'external'))
  reject()
  expect(readFileSync(join(outside, 'SKILL.md'), 'utf8')).toBe('external sentinel')
})

test('reports independent successful and conflicting targets, with filesystem errors taking priority', () => {
  write(join(claude, 'SKILL.md'), 'unmanaged')
  const both = result(['install', '--agent', 'claude-code', '--agent', 'universal'], 1).value.items
  expect(both.map(i => [i.agent, i.action, i.state])).toEqual([['universal', 'installed', 'up-to-date'], ['claude-code', 'failed', 'unmanaged']])
  expect(contents(universal)).toEqual(contents(bundled))
  expect(readFileSync(join(claude, 'SKILL.md'), 'utf8')).toBe('unmanaged')
  write(join(universal, 'SKILL.md'), 'modified')
  rmSync(dirname(claude), { recursive: true })
  write(dirname(claude), 'not a directory')
  const status = result([], 4).value.items
  expect(status.map(i => i.state)).toEqual(['modified', 'error'])
  const failed = result(['update'], 4).value.items
  expect(failed.map(i => [i.action, i.state])).toEqual([['failed', 'modified'], ['failed', 'error']])
  expect(readFileSync(dirname(claude), 'utf8')).toBe('not a directory')
  expect(readFileSync(join(universal, 'SKILL.md'), 'utf8')).toBe('modified')
})
