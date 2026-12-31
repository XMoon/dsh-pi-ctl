import { afterEach, beforeEach, expect, test } from 'vitest'
import { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'

const bundled = resolve('skills/dsh-pi-ctl')
const marker = '.dsh-pi-ctl-install.json'
const actualVersion = JSON.parse(readFileSync('package.json', 'utf8')).version
const expectedFiles = ['SKILL.md', 'references/files-and-runtime.md', 'references/interaction.md', 'references/management.md']
let root, home, cwd, universal, claude, cli, env

function write(path, bytes, mode) {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, bytes)
  if (mode !== undefined) chmodSync(path, mode)
}

const hash = bytes => createHash('sha256').update(bytes).digest('hex')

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

// Snapshot a tree without following symlinks, including the marker.
function tree(dir, prefix = '') {
  return readdirSync(dir).sort().flatMap(name => {
    const path = join(dir, name)
    const rel = prefix ? `${prefix}/${name}` : name
    const stat = lstatSync(path)
    if (stat.isSymbolicLink()) return [[rel, 'symlink']]
    if (stat.isDirectory()) return [[rel, 'directory'], ...tree(path, rel)]
    if (stat.isFile()) return [[rel, 'file', readFileSync(path).toString('base64')]]
    return [[rel, 'other']]
  })
}

function inodes(dir, prefix = '') {
  return readdirSync(dir).sort().flatMap(name => {
    const path = join(dir, name)
    const rel = prefix ? `${prefix}/${name}` : name
    const stat = lstatSync(path)
    const own = [[rel, stat.ino]]
    return stat.isDirectory() ? [...own, ...inodes(path, rel)] : own
  })
}

function copiedPackage(label = 'candidate') {
  const pkg = join(root, label)
  mkdirSync(pkg)
  for (const path of ['dist', 'skills', 'package.json']) cpSync(resolve(path), join(pkg, path), { recursive: true })
  symlinkSync(resolve('node_modules'), join(pkg, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir')
  cli = join(pkg, 'dist/cli.js')
  return { pkg, skill: join(pkg, 'skills/dsh-pi-ctl') }
}

function forgedFixtures(skill) {
  const hashOf = file => hash(readFileSync(join(skill, file)))
  const valid = {
    schema: 1, source: '@xmoon76/dsh-pi-ctl', version: actualVersion,
    files: Object.fromEntries(expectedFiles.map(file => [file, hashOf(file)])),
  }
  const sk = hashOf('SKILL.md')
  const variants = [
    { ...valid, files: { ...valid.files, '../escape.md': sk } },
    { ...valid, files: { ...valid.files, '/absolute.md': sk } },
    { ...valid, files: { ...valid.files, 'references/../escape.md': sk } },
    { ...valid, files: { ...valid.files, 'references\\nested.md': sk } },
    { ...valid, files: { ...valid.files, 'references//empty.md': sk } },
    { ...valid, files: { ...valid.files, 'references/.dsh-pi-ctl-install.json': sk } },
    { ...valid, files: { ...valid.files, 'references/.hidden': sk } },
    { ...valid, files: { 'references/interaction.md': valid.files['references/interaction.md'] } },
    { ...valid, files: { ...valid.files, 'SKILL.md': 'a'.repeat(63) } },
    { ...valid, files: { ...valid.files, 'references/new.md': 'A'.repeat(64) } },
    { ...valid, files: {} },
    { ...valid, files: [] },
    { schema: 1, source: '@xmoon76/dsh-pi-ctl', version: actualVersion, digest: 'a'.repeat(64), sha256: 'a'.repeat(64) },
    { schema: 1, source: '@xmoon76/dsh-pi-ctl', version: actualVersion, files: valid.files, sha256: sk },
    { schema: 1, source: '@xmoon76/dsh-pi-ctl', version: actualVersion, files: valid.files, digest: 'a'.repeat(64) },
    { schema: 1, source: '@xmoon76/dsh-pi-ctl', version: actualVersion, digest: 'z'.repeat(64) },
    { schema: 1, source: '@xmoon76/dsh-pi-ctl', version: actualVersion, sha256: 'A'.repeat(64) },
  ]
  return { valid, sk, variants }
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

test('bundled skill help and default entry read work offline', () => {
  const help = run(['skills', '--help']).stdout.toString()
  for (const text of ['universal', 'claude-code', '--scope', '--dir', 'update']) expect(help).toContain(text)
  expect(run(['skills', 'show', '--help']).stdout.toString()).toContain('--files')
  const entry = readFileSync(join(bundled, 'SKILL.md'))
  expect(run(['--config', join(root, 'missing.toml'), 'skills', 'show']).stdout).toEqual(entry)
  expect(run(['skills', 'show', 'SKILL.md']).stdout).toEqual(entry)
  expect(result(['show']).value).toEqual({ path: 'SKILL.md', encoding: 'utf8', data: entry.toString() })
  expect(result([]).value.items.map(i => i.state)).toEqual(['not-installed', 'not-installed'])
  expect(readdirSync(home)).toEqual(['.config'])
})

test('bundled skill lists sorted files and reads every bundled file raw or as JSON', () => {
  expect(result(['show', '--files']).value).toEqual({ name: 'dsh-pi-ctl', files: expectedFiles })
  expect(JSON.parse(run(['skills', 'show', '--files']).stdout.toString()).value.files).toEqual(expectedFiles)
  for (const file of expectedFiles) {
    const bytes = readFileSync(join(bundled, file))
    expect(run(['skills', 'show', file]).stdout).toEqual(bytes)
    expect(result(['show', file]).value).toEqual({ path: file, encoding: 'utf8', data: bytes.toString() })
  }
})

test('rejects invalid skill file requests and paths without stdout', () => {
  const outside = join(root, 'outside-secret')
  write(outside, 'not a bundled file')
  for (const path of [outside, '../package.json', './SKILL.md', 'references/../SKILL.md', 'references\\nested\\guide.md', 'references', 'references/', 'missing.md', '', '/SKILL.md']) {
    const read = run(['skills', 'show', path], 2)
    expect(read.stdout.length).toBe(0)
    expect(read.stderr.length).toBeGreaterThan(0)
  }
  result(['show', 'SKILL.md', '--files'], 2)
  result(['show', '--agent', 'universal'], 2)
  expect(readdirSync(home)).toEqual(['.config'])
})

test('SKILL.md stays concise and explicitly indexes every bundled reference', () => {
  const files = result(['show', '--files']).value.files
  const entry = readFileSync(join(bundled, 'SKILL.md'))
  const text = entry.toString('utf8')
  expect(Buffer.byteLength(text.replace(/\r\n/g, '\n'), 'utf8')).toBeLessThanOrEqual(12 * 1024)
  expect(text.trimEnd().split('\n').length).toBeLessThanOrEqual(190)
  expect(text).toContain('## References')
  expect(text).toContain('skills show --files')
  expect(text).toContain('skills show <relative-file>')
  expect(text).toContain('skills show references/<file>')
  const references = files.filter(file => file.startsWith('references/'))
  expect(references).toEqual(['references/files-and-runtime.md', 'references/interaction.md', 'references/management.md'])
  for (const reference of references) {
    expect(text).toContain(reference)
    expect(readFileSync(join(bundled, reference)).length).toBeGreaterThan(0)
  }
})

test('installs, skips unchanged updates, updates and uninstalls the multi-file tree safely', () => {
  const { pkg, skill } = copiedPackage()
  const manifest = JSON.parse(readFileSync(join(pkg, 'package.json'), 'utf8'))
  const installed = result(['install', '--agent', 'universal']).value.items[0]
  expect(installed).toMatchObject({ state: 'up-to-date', action: 'installed', installedVersion: actualVersion })
  expect(contents(universal)).toEqual(contents(skill))
  expect(readFileSync(join(universal, 'SKILL.md'))).toEqual(readFileSync(join(skill, 'SKILL.md')))
  expect(readFileSync(join(universal, 'references/interaction.md'))).toEqual(readFileSync(join(skill, 'references/interaction.md')))
  const installedMarker = JSON.parse(readFileSync(join(universal, marker), 'utf8'))
  expect(installedMarker).toEqual({
    schema: 1, source: '@xmoon76/dsh-pi-ctl', version: actualVersion,
    files: Object.fromEntries(expectedFiles.map(file => [file, hash(readFileSync(join(skill, file)))]))
  })
  expect(Object.keys(installedMarker.files)).toEqual(expectedFiles)
  expect(installedMarker).not.toHaveProperty('digest')
  expect(installedMarker).not.toHaveProperty('sha256')

  // Simulate a different installed CTL package without changing bundled contents.
  write(join(pkg, 'package.json'), JSON.stringify({ ...manifest, version: '0.0.9' }))
  const beforeTree = tree(universal)
  const beforeInodes = inodes(universal)
  const beforeDirIno = statSync(universal).ino
  const beforeMarker = readFileSync(join(universal, marker))
  const unchanged = result(['update']).value.items
  expect(unchanged[0]).toMatchObject({ state: 'up-to-date', action: 'unchanged', installedVersion: actualVersion })
  expect(unchanged[1]).toMatchObject({ state: 'not-installed', action: 'skipped' })
  expect(readFileSync(join(universal, marker))).toEqual(beforeMarker)
  expect(tree(universal)).toEqual(beforeTree)
  expect(statSync(universal).ino).toBe(beforeDirIno)
  expect(inodes(universal)).toEqual(beforeInodes)
  expect(result(['install', '--agent', 'universal']).value.items[0]).toMatchObject({ action: 'unchanged', state: 'up-to-date' })
  expect(inodes(universal)).toEqual(beforeInodes)

  // Update A: modify one reference, add a nested reference, retire management.md.
  write(join(skill, 'references/interaction.md'), Buffer.concat([readFileSync(join(skill, 'references/interaction.md')), Buffer.from('\nUpdated interaction guide\n')]))
  write(join(skill, 'references/extra/new-guide.md'), '# New guide\n')
  rmSync(join(skill, 'references/management.md'))
  expect(result([]).value.items[0]).toMatchObject({ state: 'outdated', installedVersion: actualVersion })
  const updatedA = result(['update']).value.items[0]
  expect(updatedA).toMatchObject({ state: 'up-to-date', action: 'updated', previousVersion: actualVersion, installedVersion: '0.0.9' })
  expect(readFileSync(join(universal, 'references/interaction.md'))).toEqual(readFileSync(join(skill, 'references/interaction.md')))
  expect(readFileSync(join(universal, 'references/extra/new-guide.md'), 'utf8')).toBe('# New guide\n')
  expect(existsSync(join(universal, 'references/management.md'))).toBe(false)
  const filesA = ['SKILL.md', 'references/extra/new-guide.md', 'references/files-and-runtime.md', 'references/interaction.md']
  const markerA = JSON.parse(readFileSync(join(universal, marker), 'utf8'))
  expect(Object.keys(markerA.files)).toEqual(filesA)
  expect(markerA.files).toEqual(Object.fromEntries(filesA.map(file => [file, hash(readFileSync(join(skill, file)))])))

  // Update B: retire the nested file and its now-empty directory, add a deeper reference.
  rmSync(join(skill, 'references/extra'), { recursive: true })
  write(join(skill, 'references/topics/deep/note.md'), '# Nested note\n')
  const updatedB = result(['update']).value.items[0]
  expect(updatedB).toMatchObject({ state: 'up-to-date', action: 'updated', previousVersion: '0.0.9', installedVersion: '0.0.9' })
  expect(existsSync(join(universal, 'references/extra'))).toBe(false)
  expect(readFileSync(join(universal, 'references/topics/deep/note.md'), 'utf8')).toBe('# Nested note\n')
  const filesB = ['SKILL.md', 'references/files-and-runtime.md', 'references/interaction.md', 'references/topics/deep/note.md']
  expect(Object.keys(JSON.parse(readFileSync(join(universal, marker), 'utf8')).files)).toEqual(filesB)

  // Uninstall removes only managed files and empty managed directories, preserving neighbors.
  const neighbor = join(dirname(universal), 'other/SKILL.md')
  write(neighbor, 'neighbor')
  expect(result(['uninstall', '--agent', 'universal']).value.items[0]).toMatchObject({
    state: 'not-installed', action: 'uninstalled', previousVersion: '0.0.9',
  })
  expect(existsSync(universal)).toBe(false)
  expect(readFileSync(neighbor, 'utf8')).toBe('neighbor')
  expect(readdirSync(dirname(universal))).toEqual(['other'])
  expect(result(['uninstall', '--agent', 'universal']).value.items[0].action).toBe('unchanged')
})

test('migrates legacy v0.1.1 digest and v0.1.2+ sha256 single-file installations on update', () => {
  for (const { kind, version } of [{ kind: 'digest', version: '0.1.1' }, { kind: 'sha256', version: '0.1.3' }]) {
    const { skill } = copiedPackage(`candidate-${kind}`)
    const entryBytes = readFileSync(join(skill, 'SKILL.md'))
    const contentHash = hash(entryBytes)
    const legacyMarker = kind === 'digest'
      ? { schema: 1, source: '@xmoon76/dsh-pi-ctl', version, digest: hash(JSON.stringify([['SKILL.md', false, contentHash]])) }
      : { schema: 1, source: '@xmoon76/dsh-pi-ctl', version, sha256: contentHash }
    mkdirSync(universal, { recursive: true })
    writeFileSync(join(universal, 'SKILL.md'), entryBytes)
    writeFileSync(join(universal, marker), JSON.stringify(legacyMarker) + '\n')

    expect(result([]).value.items[0]).toMatchObject({ state: 'outdated', installedVersion: version })
    const updated = result(['update']).value.items[0]
    expect(updated).toMatchObject({ state: 'up-to-date', action: 'updated', previousVersion: version, installedVersion: actualVersion })
    expect(contents(universal)).toEqual(contents(skill))
    const migrated = JSON.parse(readFileSync(join(universal, marker), 'utf8'))
    expect(migrated).toEqual({
      schema: 1, source: '@xmoon76/dsh-pi-ctl', version: actualVersion,
      files: Object.fromEntries(expectedFiles.map(file => [file, hash(readFileSync(join(skill, file)))]))
    })
    expect(Object.keys(migrated.files)).toEqual(expectedFiles)
    expect(migrated).not.toHaveProperty('digest')
    expect(migrated).not.toHaveProperty('sha256')
    expect(result(['uninstall', '--agent', 'universal']).value.items[0]).toMatchObject({
      state: 'not-installed', action: 'uninstalled', previousVersion: actualVersion,
    })
    expect(existsSync(universal)).toBe(false)
  }
})

test('refuses to overwrite modified legacy digest and sha256 single-file installations', () => {
  for (const { kind, version } of [{ kind: 'digest', version: '0.1.1' }, { kind: 'sha256', version: '0.1.3' }]) {
    const { skill } = copiedPackage(`candidate-modified-${kind}`)
    const entryBytes = readFileSync(join(skill, 'SKILL.md'))
    const contentHash = hash(entryBytes)
    const legacyMarker = kind === 'digest'
      ? { schema: 1, source: '@xmoon76/dsh-pi-ctl', version, digest: hash(JSON.stringify([['SKILL.md', false, contentHash]])) }
      : { schema: 1, source: '@xmoon76/dsh-pi-ctl', version, sha256: contentHash }
    // A modified legacy SKILL.md remains modified and is never overwritten.
    mkdirSync(universal, { recursive: true })
    writeFileSync(join(universal, 'SKILL.md'), Buffer.concat([entryBytes, Buffer.from('\nLocal edit\n')]))
    writeFileSync(join(universal, marker), JSON.stringify(legacyMarker) + '\n')
    const before = tree(universal)
    expect(result([]).value.items[0]).toMatchObject({ state: 'modified', installedVersion: version })
    for (const operation of ['install', 'update', 'uninstall']) {
      expect(result([operation, '--agent', 'universal'], 1).value.items[0]).toMatchObject({
        state: 'modified', action: 'failed', code: 'CTL_SKILL_CONFLICT',
      })
      expect(tree(universal)).toEqual(before)
    }
  }
})

test('refuses overwriting or uninstalling a modified reference', () => {
  copiedPackage()
  result(['install', '--agent', 'universal'])
  const reject = state => {
    const before = tree(universal)
    expect(result([]).value.items[0].state).toBe(state)
    for (const operation of ['install', 'update', 'uninstall']) {
      expect(result([operation, '--agent', 'universal'], 1).value.items[0]).toMatchObject({
        state, action: 'failed', code: 'CTL_SKILL_CONFLICT',
      })
      expect(tree(universal)).toEqual(before)
    }
  }
  const reference = join(universal, 'references/interaction.md')
  const original = readFileSync(reference)
  writeFileSync(reference, 'user edited reference')
  reject('modified')
  expect(readFileSync(reference, 'utf8')).toBe('user edited reference')
})

test('refuses unmanaged files and empty directories under references', () => {
  const { skill } = copiedPackage()
  result(['install', '--agent', 'universal'])
  const reject = state => {
    const before = tree(universal)
    expect(result([]).value.items[0].state).toBe(state)
    for (const operation of ['install', 'update', 'uninstall']) {
      expect(result([operation, '--agent', 'universal'], 1).value.items[0]).toMatchObject({
        state, action: 'failed', code: 'CTL_SKILL_CONFLICT',
      })
      expect(tree(universal)).toEqual(before)
    }
  }
  const extra = join(universal, 'references/local-notes.md')
  write(extra, 'user notes')
  reject('unmanaged')
  rmSync(extra)

  const empty = join(universal, 'references/empty')
  mkdirSync(empty)
  reject('unmanaged')
  rmSync(empty, { recursive: true })
})

test('refuses symlinks under references and a deleted managed reference', () => {
  const { skill } = copiedPackage()
  result(['install', '--agent', 'universal'])
  const reject = state => {
    const before = tree(universal)
    expect(result([]).value.items[0].state).toBe(state)
    for (const operation of ['install', 'update', 'uninstall']) {
      expect(result([operation, '--agent', 'universal'], 1).value.items[0]).toMatchObject({
        state, action: 'failed', code: 'CTL_SKILL_CONFLICT',
      })
      expect(tree(universal)).toEqual(before)
    }
  }
  const outsideDir = join(root, 'outside-references-link')
  mkdirSync(outsideDir)
  write(join(outsideDir, 'sentinel.txt'), 'external sentinel')
  const link = join(universal, 'references/linked')
  symlinkSync(outsideDir, link, process.platform === 'win32' ? 'junction' : 'dir')
  reject('unmanaged')
  rmSync(link, { recursive: true, force: true })
  expect(readFileSync(join(outsideDir, 'sentinel.txt'), 'utf8')).toBe('external sentinel')

  const removed = join(universal, 'references/files-and-runtime.md')
  rmSync(removed)
  reject('unmanaged')
  writeFileSync(removed, readFileSync(join(skill, 'references/files-and-runtime.md')))
})

test('keeps executable SKILL.md up-to-date without writing on unchanged update', () => {
  result(['install', '--agent', 'universal'])
  if (process.platform !== 'win32') {
    chmodSync(join(universal, 'SKILL.md'), 0o755)
    expect(result([]).value.items[0].state).toBe('up-to-date')
    chmodSync(join(universal, 'SKILL.md'), 0o644)
  }
  expect(result(['update']).value.items[0].action).toBe('unchanged')
})

test('rejects forged marker paths, missing SKILL.md and non-UTF-8 markers as unmanaged', () => {
  const { skill } = copiedPackage()
  cpSync(skill, universal, { recursive: true })
  const { valid, variants } = forgedFixtures(skill)
  writeFileSync(join(universal, marker), JSON.stringify(valid) + '\n')
  for (const record of variants.slice(0, 8)) {
    writeFileSync(join(universal, marker), JSON.stringify(record) + '\n')
    expect(result([]).value.items[0].state).toBe('unmanaged')
  }
  writeFileSync(join(universal, marker), Buffer.from([0xff, 0xfe, 0xfd]))
  expect(result([]).value.items[0].state).toBe('unmanaged')
})

test('rejects malformed marker hashes, file maps and mutually exclusive fields as unmanaged', () => {
  const { skill } = copiedPackage()
  cpSync(skill, universal, { recursive: true })
  const { variants } = forgedFixtures(skill)
  for (const record of variants.slice(8)) {
    writeFileSync(join(universal, marker), JSON.stringify(record) + '\n')
    expect(result([]).value.items[0].state).toBe('unmanaged')
  }
})

test('refuses install, update and uninstall writes for representative forged markers', () => {
  const { skill } = copiedPackage()
  cpSync(skill, universal, { recursive: true })
  const { variants } = forgedFixtures(skill)
  // Out-of-bounds path, missing SKILL.md, and mutually exclusive files + sha256.
  const representatives = [variants[0], variants[7], variants[13]]
  for (const record of representatives) {
    writeFileSync(join(universal, marker), JSON.stringify(record) + '\n')
    const before = tree(universal)
    for (const operation of ['install', 'update', 'uninstall']) {
      expect(result([operation, '--agent', 'universal'], 1).value.items[0]).toMatchObject({
        state: 'unmanaged', action: 'failed', code: 'CTL_SKILL_CONFLICT',
      })
      expect(tree(universal)).toEqual(before)
    }
  }
})

test('rejects hidden or marker-bearing bundled skill trees with CTL_SKILL_BUNDLE', () => {
  rejectInvalidBundles([
    ['hidden', skill => write(join(skill, '.hidden'), 'hidden')],
    ['marker', skill => write(join(skill, marker), '{}')],
  ])
})

test('validates bundled UTF-8 on demand and requires SKILL.md for listing and management', () => {
  {
    const { skill } = copiedPackage('candidate-bundle-nonutf8')
    write(join(skill, 'references/bad.md'), Buffer.from([0xff, 0xfe]))
    expect(result(['show', '--files']).value.files).toContain('references/bad.md')
    expect(result(['show', 'SKILL.md']).value.path).toBe('SKILL.md')
    for (const args of [['show', 'references/bad.md'], ['install', '--agent', 'universal'], []]) {
      expect(result(args, 4), args.join(' ')).toMatchObject({ kind: 'error', code: 'CTL_SKILL_BUNDLE' })
    }
  }
  {
    const { skill } = copiedPackage('candidate-bundle-missing')
    rmSync(join(skill, 'SKILL.md'))
    for (const args of [['show', '--files'], ['install', '--agent', 'universal'], []]) {
      expect(result(args, 4), args.join(' ')).toMatchObject({ kind: 'error', code: 'CTL_SKILL_BUNDLE' })
    }
  }
})

test.skipIf(process.platform === 'win32')('allows packaged symlinks in bundled skill files and directories', () => {
  const { skill } = copiedPackage('candidate-bundle-link')
  const outsideDir = join(root, 'outside-bundle-link')
  write(join(outsideDir, 'linked.md'), '# linked reference\n')
  symlinkSync(join(outsideDir, 'linked.md'), join(skill, 'references/linked.md'))
  symlinkSync(outsideDir, join(skill, 'references/external'), 'dir')
  const files = result(['show', '--files']).value.files
  expect(files).toEqual(expect.arrayContaining(['references/linked.md', 'references/external/linked.md']))
  expect(run(['skills', 'show', 'references/linked.md']).stdout.toString()).toBe('# linked reference\n')
  expect(result(['show', 'references/external/linked.md']).value.data).toBe('# linked reference\n')
  expect(result(['install', '--agent', 'universal']).value.items[0]).toMatchObject({ state: 'up-to-date', action: 'installed' })
  expect(readFileSync(join(universal, 'references/linked.md'), 'utf8')).toBe('# linked reference\n')
  expect(readFileSync(join(universal, 'references/external/linked.md'), 'utf8')).toBe('# linked reference\n')
  const installedMarker = JSON.parse(readFileSync(join(universal, marker), 'utf8'))
  expect(installedMarker.files['references/linked.md']).toBe(hash('# linked reference\n'))
  expect(installedMarker.files['references/external/linked.md']).toBe(hash('# linked reference\n'))
})

test.skipIf(process.platform === 'win32')('allows a symlinked bundled skill root', () => {
  const { skill } = copiedPackage('candidate-bundle-root-link')
  const outsideDir = join(root, 'outside-bundle-root')
  write(join(outsideDir, 'SKILL.md'), 'external sentinel')
  write(join(outsideDir, 'references/guide.md'), 'external reference')
  rmSync(skill, { recursive: true })
  symlinkSync(outsideDir, skill, process.platform === 'win32' ? 'junction' : 'dir')
  expect(result(['show', '--files']).value.files).toEqual(['SKILL.md', 'references/guide.md'])
  expect(result(['show', 'SKILL.md']).value.data).toBe('external sentinel')
  expect(result(['install', '--agent', 'universal']).value.items[0]).toMatchObject({ state: 'up-to-date', action: 'installed' })
  expect(readFileSync(join(universal, 'SKILL.md'), 'utf8')).toBe('external sentinel')
  expect(readFileSync(join(universal, 'references/guide.md'), 'utf8')).toBe('external reference')
  expect(lstatSync(skill).isSymbolicLink()).toBe(true)
})

test.skipIf(process.platform === 'win32' || typeof process.getuid !== 'function' || process.getuid() === 0)('reports unreadable markers as filesystem errors instead of unmanaged', () => {
  result(['install', '--agent', 'universal'])
  const recordPath = join(universal, marker)
  chmodSync(recordPath, 0o000)
  try {
    const item = result([], 4).value.items.find(item => item.agent === 'universal')
    expect(item).toMatchObject({ state: 'error', code: 'EACCES' })
    expect(item.message).toMatch(/EACCES/)
  } finally {
    chmodSync(recordPath, 0o600)
  }
  expect(result([]).value.items.find(item => item.agent === 'universal').state).toBe('up-to-date')
})

function rejectInvalidBundles(cases) {
  for (const [index, [name, mutate]] of cases.entries()) {
    const { skill } = copiedPackage(`candidate-bundle-${index}`)
    const outsideDir = join(root, `outside-bundle-${index}`)
    mkdirSync(outsideDir)
    write(join(outsideDir, 'sentinel.txt'), 'external sentinel')
    mutate(skill, outsideDir)
    for (const args of [['show', '--files'], ['install', '--agent', 'universal'], []]) {
      expect(result(args, 4), name).toMatchObject({ kind: 'error', code: 'CTL_SKILL_BUNDLE' })
    }
    expect(readFileSync(join(outsideDir, 'sentinel.txt'), 'utf8')).toBe('external sentinel')
  }
}

test('requires explicit mutation targets outside a TTY', () => {
  for (const args of [ ['install'], ['uninstall'], ['install', '--agent', 'codex'], ['install', '--dir', 'custom', '--scope', 'user'], ['install', '--dir', 'custom', '--agent', 'universal'], ['install', '--scope', 'global'], ['install', '--scope', 'project', '--agent', 'universal'] ]) result(args, 2)
  run(['skills', 'install'], 2)
  expect(result(['update']).value.items.every(i => i.action === 'skipped')).toBe(true)
  expect(result(['update', '--agent', 'universal'], 1).value.items[0].state).toBe('not-installed')
  expect(result(['uninstall', '--agent', 'universal']).value.items[0].action).toBe('unchanged')
  expect(readdirSync(home)).toEqual(['.config'])
})

test('isolates user, project and custom skill scopes', () => {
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

test('refuses locally modified or unmanaged SKILL.md content and keeps executable mode up-to-date', () => {
  result(['install', '--agent', 'universal'])
  const path = join(universal, 'SKILL.md')
  const original = readFileSync(path)
  const record = readFileSync(join(universal, marker))
  const reject = (state, operations = ['update']) => {
    const before = contents(universal)
    expect(result([]).value.items[0].state).toBe(state)
    for (const operation of operations) {
      expect(result([operation, '--agent', 'universal'], 1).value.items[0]).toMatchObject({ state, action: 'failed' })
      expect(contents(universal)).toEqual(before)
      expect(readFileSync(join(universal, marker))).toEqual(record)
    }
  }
  write(path, 'user edited content')
  reject('modified', ['install', 'update', 'uninstall'])
  write(path, original)
  write(join(universal, 'local-notes.md'), 'user notes')
  reject('unmanaged', ['install', 'update', 'uninstall'])
  rmSync(join(universal, 'local-notes.md'))
  if (process.platform !== 'win32') {
    chmodSync(path, 0o755)
    expect(result([]).value.items[0].state).toBe('up-to-date')
    chmodSync(path, 0o644)
  }
})

test('refuses missing SKILL.md and preserves neighboring skills on uninstall', () => {
  result(['install', '--agent', 'universal'])
  const neighbor = join(dirname(universal), 'other/SKILL.md')
  write(neighbor, 'neighbor')
  const path = join(universal, 'SKILL.md')
  const original = readFileSync(path)
  const record = readFileSync(join(universal, marker))
  const reject = state => {
    const before = contents(universal)
    expect(result([]).value.items[0].state).toBe(state)
    for (const operation of ['install', 'update', 'uninstall']) {
      expect(result([operation, '--agent', 'universal'], 1).value.items[0]).toMatchObject({ state, action: 'failed' })
      expect(contents(universal)).toEqual(before)
      expect(readFileSync(join(universal, marker))).toEqual(record)
    }
  }
  rmSync(path)
  reject('unmanaged')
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
})

test('does not claim damaged installed markers or symlinks inside a managed skill tree', () => {
  const outside = join(root, 'outside-skill')
  write(join(outside, 'SKILL.md'), 'external sentinel')
  result(['install', '--agent', 'universal'])
  const recordPath = join(universal, marker)
  const valid = readFileSync(recordPath)
  const invalid = Buffer.from(valid)
  invalid[invalid.indexOf(Buffer.from(actualVersion))] = 255
  write(recordPath, invalid)
  const reject = () => {
    expect(result(['--agent', 'universal']).value.items[0].state).toBe('unmanaged')
    expect(result(['update', '--agent', 'universal'], 1).value.items[0].action).toBe('failed')
  }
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
