import { createHash, randomUUID } from 'node:crypto'
import { lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmdirSync, rmSync, statSync, unlinkSync, writeFileSync, type Stats } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { CliError, codeOf, inputError, messageOf } from './errors.js'
import { chooseLine } from './profiles.js'
import { terminalText, type Result } from './output.js'

const name = 'dsh-pi-ctl'
const source = '@xmoon76/dsh-pi-ctl'
const marker = '.dsh-pi-ctl-install.json'
const skillFile = 'SKILL.md'
const bundleRoot = fileURLToPath(new URL('../skills/dsh-pi-ctl', import.meta.url))
const agents = ['universal', 'claude-code'] as const
type Agent = typeof agents[number]
type Operation = 'status' | 'install' | 'update' | 'uninstall'
type State = 'not-installed' | 'up-to-date' | 'outdated' | 'modified' | 'unmanaged' | 'error'
type Action = 'installed' | 'updated' | 'uninstalled' | 'unchanged' | 'skipped' | 'failed'
export type SkillOptions = { agent?: string[]; scope?: string; dir?: string }
type Target = { agent: Agent | 'custom'; scope: 'user' | 'project' | 'custom'; path: string }
type Item = Target & { state: State; installedVersion?: string; action?: Action; code?: string; message?: string }
type BundleFile = { path: string; bytes: Buffer; text: string; sha256: string }
type Bundle = { files: BundleFile[]; byPath: Map<string, BundleFile> }
type RecordFile = { schema: 1; source: typeof source; version: string; files: Record<string, string> }
type MarkerRecord =
  | { kind: 'digest'; version: string; digest: string }
  | { kind: 'sha256'; version: string; sha256: string }
  | { kind: 'files'; version: string; files: Map<string, string> }
type Inspection = { item: Item; record?: MarkerRecord }

const sha = (bytes: Uint8Array | string): string => createHash('sha256').update(bytes).digest('hex')
const lexical = (a: string, b: string): number => a < b ? -1 : a > b ? 1 : 0

function bundleError(message: string): CliError {
  return new CliError('CTL_SKILL_BUNDLE', `Invalid bundled skill: ${message}`)
}

function listBundleFiles(): string[] {
  const files: string[] = []
  const visit = (dir: string, prefix: string): void => {
    let names: string[]
    try { names = readdirSync(dir) } catch (error) { throw bundleError(messageOf(error)) }
    for (const entry of names) {
      const rel = prefix ? `${prefix}/${entry}` : entry
      if (entry === marker) throw bundleError(`unexpected installation marker ${rel}.`)
      if (entry === '.' || entry === '..' || entry.startsWith('.') || entry.includes('\\') || entry.includes('\0')) {
        throw bundleError(`unsupported entry ${rel}.`)
      }
      const path = join(dir, entry)
      let stat: Stats
      try { stat = statSync(path) } catch (error) { throw bundleError(messageOf(error)) }
      if (stat.isDirectory()) { visit(path, rel); continue }
      if (!stat.isFile()) throw bundleError(`not a regular file or directory: ${rel}.`)
      files.push(rel)
    }
  }
  let root: Stats
  try { root = statSync(bundleRoot) } catch (error) { throw bundleError(messageOf(error)) }
  if (!root.isDirectory()) throw bundleError('missing skill directory.')
  visit(bundleRoot, '')
  files.sort(lexical)
  if (!files.includes(skillFile)) throw bundleError(`missing ${skillFile}.`)
  return files
}

function bundle(): Bundle {
  const files: BundleFile[] = listBundleFiles().map(rel => {
    let bytes: Buffer
    let text: string
    try {
      bytes = readFileSync(join(bundleRoot, ...rel.split('/')))
      text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
    } catch (error) {
      throw bundleError(`${rel}: ${messageOf(error)}`)
    }
    return { path: rel, bytes, text, sha256: sha(bytes) }
  })
  return { files, byPath: new Map(files.map(file => [file.path, file])) }
}

function isSafeRelativePath(path: string): boolean {
  if (path === '' || path === marker || path.includes('\\') || path.includes('\0')) return false
  const parts = path.split('/')
  return parts.every(part => part !== '' && part !== '.' && part !== '..' && !part.startsWith('.') && part !== marker)
}

export function showSkill(path: string | undefined, list: boolean, json: boolean): Result | string {
  if (list && path !== undefined) throw inputError('Choose a file or --files, not both.')
  if (list) return { kind: 'ok', value: { name, files: listBundleFiles() } }
  const requested = path ?? skillFile
  if (!isSafeRelativePath(requested)) throw inputError('Expected a relative file path from skills show --files.')
  const target = join(bundleRoot, ...requested.split('/'))
  let stat: Stats
  try { stat = statSync(target) } catch (error) {
    const code = codeOf(error)
    if (code === 'ENOENT' || code === 'ENOTDIR') throw inputError(`No bundled skill file: ${requested}. Use skills show --files.`)
    throw bundleError(`${requested}: ${messageOf(error)}`)
  }
  if (!stat.isFile()) throw inputError(`No bundled skill file: ${requested}. Use skills show --files.`)
  let text: string
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(readFileSync(target))
  } catch (error) {
    throw bundleError(`${requested}: ${messageOf(error)}`)
  }
  if (json) return { kind: 'ok', value: { path: requested, encoding: 'utf8', data: text } }
  return text
}

function projectRoot(): string {
  let dir = process.cwd()
  for (;;) {
    const git = lstatSync(join(dir, '.git'), { throwIfNoEntry: false })
    if (git?.isFile() || git?.isDirectory()) return dir
    const parent = dirname(dir)
    if (parent === dir) throw inputError('No Git project root. Use --dir to specify a skills directory.')
    dir = parent
  }
}

// Resolve user-chosen root symlinks and existing ancestors even before mkdir.
// A broken link or a non-directory is an IO error, not a missing installation.
function canonicalRoot(path: string): string {
  const stat = lstatSync(path, { throwIfNoEntry: false })
  if (stat !== undefined) {
    const actual = realpathSync(path)
    if (!statSync(actual).isDirectory()) throw new CliError('CTL_SKILL_ROOT', `Not a skills directory: ${path}`)
    return actual
  }
  return join(canonicalRoot(dirname(path)), relative(dirname(path), path))
}

function customRoot(path: string): string {
  if (!path || path.includes('\0') || (path.startsWith('~') && !path.startsWith('~/'))) throw inputError('Specify a skills root path, absolute or relative (or ~/...).')
  return path.startsWith('~/') ? join(homedir(), path.slice(2)) : resolve(path)
}

async function targets(options: SkillOptions, operation: Operation, allowInteractive: boolean, signal: AbortSignal): Promise<Target[]> {
  const selected = options.agent ?? []
  if (selected.some(agent => !agents.includes(agent as Agent))) throw inputError('Choose --agent universal or claude-code.')
  if (options.scope !== undefined && options.scope !== 'user' && options.scope !== 'project') throw inputError('Choose --scope user or project.')
  if (options.dir !== undefined) {
    if (selected.length || options.scope !== undefined) throw inputError('--dir cannot be combined with --agent or --scope.')
    return [{ agent: 'custom', scope: 'custom', path: join(customRoot(options.dir), name) }]
  }
  const scope = options.scope === 'project' ? 'project' : 'user'
  const base = scope === 'project' ? projectRoot() : homedir()
  const choices: Target[] = agents.map(agent => ({ agent, scope, path: join(base, agent === 'universal' ? '.agents' : '.claude', 'skills', name) }))
  if (selected.length) return choices.filter(target => selected.includes(target.agent))
  if (operation === 'status' || operation === 'update') return choices
  if (!allowInteractive) throw inputError(`Specify --agent or --dir; for example, skills ${operation} --agent universal.`)
  process.stderr.write(`${operation === 'install' ? 'Install' : 'Uninstall'} ${name} skill:\n  1. Universal (DSH, Codex, OpenCode, ...) — ${terminalText(choices[0]!.path)}${operation === 'install' ? ' (recommended)' : ''}\n  2. Claude Code — ${terminalText(choices[1]!.path)}\n  3. Both\n`)
  const selection = (await chooseLine('Select target (number, or Enter to cancel): ', signal)).trim()
  if (selection === '1') return [choices[0]!]
  if (selection === '2') return [choices[1]!]
  if (selection === '3') return choices
  throw new CliError('CTL_SELECTION_CANCELLED', 'No skill target selected.', 2)
}

const hex64 = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
const plainObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

function readRecord(path: string): MarkerRecord | undefined {
  const stat = lstatSync(path, { throwIfNoEntry: false })
  if (!stat?.isFile()) return undefined
  const bytes = readFileSync(path)
  let value: unknown
  try { value = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)) } catch { return undefined }
  if (!plainObject(value)) return undefined
  if (value.schema !== 1 || value.source !== source || typeof value.version !== 'string' || !value.version) return undefined
  const hasDigest = Object.hasOwn(value, 'digest')
  const hasSha256 = Object.hasOwn(value, 'sha256')
  const hasFiles = Object.hasOwn(value, 'files')
  if (Number(hasDigest) + Number(hasSha256) + Number(hasFiles) !== 1) return undefined
  if (hasDigest) return hex64(value.digest) ? { kind: 'digest', version: value.version, digest: value.digest } : undefined
  if (hasSha256) return hex64(value.sha256) ? { kind: 'sha256', version: value.version, sha256: value.sha256 } : undefined
  if (!plainObject(value.files)) return undefined
  const entries = Object.entries(value.files)
  if (entries.length === 0) return undefined
  const files = new Map<string, string>()
  for (const [filePath, hash] of entries) {
    if (!isSafeRelativePath(filePath) || !hex64(hash)) return undefined
    files.set(filePath, hash)
  }
  if (!files.has(skillFile)) return undefined
  return { kind: 'files', version: value.version, files }
}

function managedFiles(record: MarkerRecord): string[] {
  return record.kind === 'files' ? [...record.files.keys()].sort(lexical) : [skillFile]
}

function errorItem(target: Target, error: unknown): Item {
  return { ...target, state: 'error', code: codeOf(error) ?? 'CTL_SKILL_IO', message: messageOf(error) }
}

function inspect(target: Target, current: Bundle): Inspection {
  try {
    const stat = lstatSync(target.path, { throwIfNoEntry: false })
    if (!stat) return { item: { ...target, state: 'not-installed' } }
    if (stat.isSymbolicLink() || !stat.isDirectory()) return { item: { ...target, state: 'unmanaged' } }
    const record = readRecord(join(target.path, marker))
    if (!record) return { item: { ...target, state: 'unmanaged' } }
    const managed = managedFiles(record)
    const managedSet = new Set(managed)
    const requiredDirs = new Set<string>()
    for (const rel of managed) {
      const parts = rel.split('/')
      for (let index = 1; index < parts.length; index++) requiredDirs.add(parts.slice(0, index).join('/'))
    }
    const found = new Map<string, Stats>()
    const walk = (dir: string, prefix: string): boolean => {
      for (const entry of readdirSync(dir).sort(lexical)) {
        const rel = prefix ? `${prefix}/${entry}` : entry
        if (rel === marker) continue
        const path = join(dir, entry)
        const entryStat = lstatSync(path)
        if (entryStat.isSymbolicLink()) return false
        if (entryStat.isDirectory()) {
          if (!requiredDirs.has(rel) || !walk(path, rel)) return false
        } else if (entryStat.isFile()) {
          if (!managedSet.has(rel)) return false
          found.set(rel, entryStat)
        } else return false
      }
      return true
    }
    if (!walk(target.path, '') || managed.some(rel => !found.has(rel))) return { item: { ...target, state: 'unmanaged' } }
    const hashes = new Map<string, string>()
    let modified = false
    for (const rel of managed) {
      const entryStat = found.get(rel)!
      const actual = sha(readFileSync(managedPath(target.path, rel)))
      hashes.set(rel, actual)
      if (record.kind === 'files') {
        if (actual !== record.files.get(rel)) modified = true
      } else if (record.kind === 'sha256') {
        if (actual !== record.sha256) modified = true
      } else if (sha(JSON.stringify([[skillFile, Boolean(entryStat.mode & 0o111), actual]])) !== record.digest) {
        modified = true
      }
      if (modified) break
    }
    if (modified) return { item: { ...target, state: 'modified', installedVersion: record.version }, record }
    const upToDate = managed.length === current.files.length
      && managed.every(rel => hashes.get(rel) === current.byPath.get(rel)?.sha256)
    return { item: { ...target, state: upToDate ? 'up-to-date' : 'outdated', installedVersion: record.version }, record }
  } catch (error) {
    return { item: errorItem(target, error) }
  }
}

function atomicWrite(path: string, data: string | Buffer): void {
  const temp = join(dirname(path), '.' + process.pid + '-' + randomUUID() + '.tmp')
  try {
    writeFileSync(temp, data)
    renameSync(temp, path)
  } finally {
    rmSync(temp, { force: true })
  }
}

function managedPath(root: string, rel: string): string {
  return join(root, ...rel.split('/'))
}

// Deepest directories first, for safe bottom-up rmdir.
function directoryPaths(filePaths: string[]): string[] {
  const dirs = new Set<string>()
  for (const rel of filePaths) {
    const parts = rel.split('/')
    for (let index = 1; index < parts.length; index++) dirs.add(parts.slice(0, index).join('/'))
  }
  return [...dirs].sort((a, b) => (b.split('/').length - a.split('/').length) || lexical(b, a))
}

function change(target: Target, operation: Exclude<Operation, 'status'>, current: Bundle, record: RecordFile, previous: MarkerRecord | undefined, signal: AbortSignal): Action {
  if (signal.aborted) throw inputError('Interrupted before skill change.')
  const recordPath = join(target.path, marker)
  if (operation === 'uninstall') {
    const managed = previous ? managedFiles(previous) : []
    for (const rel of managed) unlinkSync(managedPath(target.path, rel))
    unlinkSync(recordPath)
    for (const dir of directoryPaths(managed)) rmdirSync(managedPath(target.path, dir))
    rmdirSync(target.path)
    return 'uninstalled'
  }
  const newPaths = current.files.map(file => file.path)
  const newSet = new Set(newPaths)
  if (operation === 'install') {
    mkdirSync(dirname(target.path), { recursive: true })
    mkdirSync(target.path)
  }
  for (const dir of directoryPaths(newPaths).reverse()) mkdirSync(managedPath(target.path, dir), { recursive: true })
  for (const file of current.files) atomicWrite(managedPath(target.path, file.path), file.bytes)
  if (operation === 'update' && previous) {
    for (const rel of managedFiles(previous)) {
      if (!newSet.has(rel)) unlinkSync(managedPath(target.path, rel))
    }
    const newDirs = new Set(directoryPaths(newPaths))
    for (const dir of directoryPaths(managedFiles(previous))) {
      if (!newDirs.has(dir)) rmdirSync(managedPath(target.path, dir))
    }
  }
  atomicWrite(recordPath, JSON.stringify(record) + '\n')
  return operation === 'install' ? 'installed' : 'updated'
}

function failed(item: Item, code: string, message: string): Item {
  return { ...item, action: 'failed', code, message }
}

function inside(root: string, path: string): boolean {
  const rel = relative(root, path)
  return rel === '' || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep))
}

export async function manageSkills(operation: Operation, options: SkillOptions, version: string, allowInteractive: boolean, signal: AbortSignal): Promise<Result> {
  const current = bundle()
  const record: RecordFile = { schema: 1, source, version, files: Object.fromEntries(current.files.map(file => [file.path, file.sha256])) }
  const selected = await targets(options, operation, allowInteractive, signal)
  const actualBundle = realpathSync(bundleRoot)
  const items: Item[] = []
  const seen = new Set<string>()
  let exit = 0
  const report = (item: Item, code = 0) => { items.push(item); exit = Math.max(exit, code) }
  for (const choice of selected) {
    let target: Target
    try {
      target = { ...choice, path: join(canonicalRoot(dirname(choice.path)), name) }
      if (inside(actualBundle, target.path) || inside(target.path, actualBundle)) throw new CliError('CTL_SKILL_ROOT', 'Cannot manage the bundled skill directory itself.')
    } catch (error) {
      const item = errorItem(choice, error)
      report(operation === 'status' ? item : { ...item, action: 'failed' }, 4)
      continue
    }
    if (seen.has(target.path)) continue
    seen.add(target.path)
    const inspected = inspect(target, current)
    const item = inspected.item
    if (operation === 'status') { report(item, item.state === 'error' ? 4 : 0); continue }
    if (item.state === 'error') { report({ ...item, action: 'failed' }, 4); continue }
    if (item.state === 'modified' || item.state === 'unmanaged') {
      report(failed(item, 'CTL_SKILL_CONFLICT', 'Existing skill is modified or unmanaged. Back it up or move it aside before installing; no files were changed.'), 1)
      continue
    }
    if (item.state === 'not-installed' && operation !== 'install') {
      if (operation === 'update' && (options.agent?.length || options.dir !== undefined)) {
        report(failed(item, 'CTL_SKILL_NOT_INSTALLED', 'Skill is not installed. Run skills install first.'), 1)
      } else report({ ...item, action: operation === 'update' ? 'skipped' : 'unchanged', ...(operation === 'update' ? { message: 'Run skills install to install this skill.' } : {}) })
      continue
    }
    if (item.state === 'up-to-date' && operation !== 'uninstall') { report({ ...item, action: 'unchanged' }); continue }
    if (item.state === 'outdated' && operation === 'install') {
      report(failed(item, 'CTL_SKILL_OUTDATED', 'Skill is installed with older or different contents. Run skills update.'), 1)
      continue
    }
    try {
      const action = change(target, operation, current, record, inspected.record, signal)
      if (operation === 'uninstall') {
        report({ ...item, state: 'not-installed', action, ...(item.installedVersion === undefined ? {} : { previousVersion: item.installedVersion }) })
      } else {
        report({
          ...target, state: 'up-to-date', installedVersion: version, action,
          ...(item.installedVersion === undefined ? {} : { previousVersion: item.installedVersion }),
        })
      }
    } catch (error) {
      report({ ...item, action: 'failed', code: codeOf(error) ?? 'CTL_SKILL_IO', message: messageOf(error) }, codeOf(error) === 'CTL_SKILL_CONFLICT' ? 1 : 4)
    }
  }
  return { kind: exit === 4 ? 'unavailable' : exit === 1 ? 'rejected' : 'ok', value: { name, version, items } }
}
