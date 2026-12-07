import { createHash } from 'node:crypto'
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync } from 'node:fs'
import { chmod, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { CliError, codeOf, inputError, messageOf } from './errors.js'
import { chooseLine } from './profiles.js'
import { terminalText, type Result } from './output.js'

const name = 'dsh-pi-ctl'
const source = '@xmoon76/dsh-pi-ctl'
const marker = '.dsh-pi-ctl-install.json'
const bundleRoot = fileURLToPath(new URL('../skills/dsh-pi-ctl/', import.meta.url))
const agents = ['universal', 'claude-code'] as const
type Agent = typeof agents[number]
type Operation = 'status' | 'install' | 'update' | 'uninstall'
type State = 'not-installed' | 'up-to-date' | 'outdated' | 'modified' | 'unmanaged' | 'error'
type Action = 'installed' | 'updated' | 'uninstalled' | 'unchanged' | 'skipped' | 'failed'
export type SkillOptions = { agent?: string[]; scope?: string; dir?: string }
type Target = { agent: Agent | 'custom'; scope: 'user' | 'project' | 'custom'; path: string }
type Item = Target & { state: State; installedVersion?: string; action?: Action; code?: string; message?: string }
type FileEntry = { bytes: Buffer; executable: boolean }
type Tree = Map<string, FileEntry>
type RecordFile = { schema: 1; source: typeof source; version: string; digest: string }

function unsupported(path: string): CliError {
  return new CliError('CTL_SKILL_UNSUPPORTED_TREE', `Not a regular skill file or directory: ${path}`, 1)
}

// Shared actual tree for enumeration, content comparison and copying. Do not
// follow symlinks, including the root of the skill itself.
function readTree(root: string, installed = false): Tree {
  const files: Tree = new Map()
  function walk(dir: string, prefix: string): void {
    if (!lstatSync(dir).isDirectory()) throw unsupported(dir)
    for (const entry of readdirSync(dir)) {
      if (installed && prefix === '' && entry === marker) continue
      const path = join(dir, entry)
      if (!installed && (entry === marker || entry.includes('\\'))) throw unsupported(path)
      const rel = prefix + entry
      const stat = lstatSync(path)
      if (stat.isDirectory()) walk(path, rel + '/')
      else if (stat.isFile()) files.set(rel, { bytes: readFileSync(path), executable: Boolean(stat.mode & 0o111) })
      else throw unsupported(path)
    }
  }
  walk(root, '')
  return new Map([...files.keys()].sort().map(path => [path, files.get(path)!]))
}

function bundle(): Tree {
  try {
    const files = readTree(resolve(bundleRoot))
    if (!files.has('SKILL.md')) throw new Error('Missing SKILL.md')
    return files
  } catch (error) {
    throw new CliError('CTL_SKILL_BUNDLE', `Invalid bundled skill: ${messageOf(error)}`)
  }
}

const sha = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex')
function digest(files: Tree): string {
  return sha(JSON.stringify([...files].map(([path, file]) => [path, file.executable, sha(file.bytes)])))
}

export function showSkill(path: string | undefined, list: boolean, json: boolean, tty: boolean): Result | Buffer {
  if (list && path !== undefined) throw inputError('Choose a file or --files, not both.')
  const files = bundle()
  if (list) return { kind: 'ok', value: { name, files: [...files.keys()] } }
  const requested = path ?? 'SKILL.md'
  if (requested.includes('\\') || requested.includes('\0') || requested.split('/').some(part => part === '' || part === '.' || part === '..')) {
    throw inputError('Expected a relative file path from skills show --files.')
  }
  const file = files.get(requested)
  if (!file) throw inputError(`No bundled skill file: ${requested}. Use skills show --files.`)
  let text: string | undefined
  if (!file.bytes.includes(0)) {
    try { text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(file.bytes) } catch { /* binary resource */ }
  }
  if (json) return { kind: 'ok', value: { path: requested, encoding: text === undefined ? 'base64' : 'utf8', data: text ?? file.bytes.toString('base64') } }
  if (tty && text === undefined) throw inputError('Binary skill file: redirect stdout to a file or use --json skills show.')
  return file.bytes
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
  return path.startsWith('~/') ? resolve(homedir(), path.slice(2)) : resolve(path)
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

function readRecord(path: string): RecordFile | undefined {
  const stat = lstatSync(path, { throwIfNoEntry: false })
  if (!stat?.isFile()) return undefined
  const bytes = readFileSync(path)
  let value: unknown
  try { value = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)) } catch { return undefined }
  if (typeof value !== 'object' || value === null) return undefined
  const r = value as Partial<RecordFile>
  if (r.schema !== 1 || r.source !== source || typeof r.version !== 'string' || !r.version || typeof r.digest !== 'string' || !/^[a-f0-9]{64}$/.test(r.digest)) return undefined
  return r as RecordFile
}

function errorItem(target: Target, error: unknown): Item {
  return { ...target, state: 'error', code: codeOf(error) ?? 'CTL_SKILL_IO', message: messageOf(error) }
}

function inspect(target: Target, current: string): Item {
  try {
    const stat = lstatSync(target.path, { throwIfNoEntry: false })
    if (!stat) return { ...target, state: 'not-installed' }
    if (!stat.isDirectory()) return { ...target, state: 'unmanaged' }
    const record = readRecord(join(target.path, marker))
    if (!record) return { ...target, state: 'unmanaged' }
    const actual = digest(readTree(target.path, true))
    const state = actual !== record.digest ? 'modified' : actual === current ? 'up-to-date' : 'outdated'
    return { ...target, state, installedVersion: record.version }
  } catch (error) {
    if (codeOf(error) === 'CTL_SKILL_UNSUPPORTED_TREE') return { ...target, state: 'unmanaged' }
    return errorItem(target, error)
  }
}

function ensureAbsent(path: string): void {
  if (lstatSync(path, { throwIfNoEntry: false })) throw new CliError('CTL_SKILL_CONFLICT', `Target already exists: ${path}`, 1)
}

async function stageFiles(dir: string, files: Tree, record: RecordFile): Promise<void> {
  mkdirSync(dir)
  for (const [path, file] of files) {
    const dest = join(dir, path)
    mkdirSync(dirname(dest), { recursive: true })
    await writeFile(dest, file.bytes)
    if (file.executable) await chmod(dest, 0o755)
  }
  await writeFile(join(dir, marker), JSON.stringify(record) + '\n')
}

// Only the current invocation owns this staging/backup directory. A failed
// publication must never erase the previous installation or an outside writer.
async function change(target: Target, operation: Exclude<Operation, 'status'>, files: Tree, record: RecordFile, signal: AbortSignal): Promise<{ action: Action; error?: unknown }> {
  const root = dirname(target.path)
  let scratch: string | undefined
  let backup: string | undefined
  let action: Action = 'failed'
  let failure: unknown
  try {
    if (signal.aborted) throw inputError('Interrupted before skill change.')
    if (operation === 'install') mkdirSync(root, { recursive: true })
    scratch = mkdtempSync(join(root, '.dsh-pi-ctl-'))
    const staged = join(scratch, 'new')
    if (operation !== 'uninstall') await stageFiles(staged, files, record)
    if (signal.aborted) throw inputError('Interrupted before skill publication.')
    if (operation !== 'install') {
      const old = join(scratch, 'old')
      renameSync(target.path, old)
      backup = old
    }
    if (operation !== 'uninstall') {
      ensureAbsent(target.path)
      renameSync(staged, target.path)
    }
    action = operation === 'install' ? 'installed' : operation === 'update' ? 'updated' : 'uninstalled'
    backup = undefined // Publication committed; the old directory is now disposable.
  } catch (error) {
    failure = error
    if (backup !== undefined) {
      try {
        ensureAbsent(target.path)
        renameSync(backup, target.path)
        backup = undefined
      } catch (restoreError) {
        failure = new CliError('CTL_SKILL_RECOVERY', `${messageOf(error)}; restore failed: ${messageOf(restoreError)}. Previous skill retained at ${backup}`)
      }
    }
  } finally {
    if (scratch !== undefined && backup === undefined) {
      try { rmSync(scratch, { recursive: true }) }
      catch (error) { failure = new CliError('CTL_SKILL_CLEANUP', `${failure === undefined ? '' : messageOf(failure) + '; '}Cleanup failed at ${scratch}: ${messageOf(error)}`) }
    }
  }
  return { action, ...(failure === undefined ? {} : { error: failure }) }
}

function failed(item: Item, code: string, message: string): Item {
  return { ...item, action: 'failed', code, message }
}

function inside(root: string, path: string): boolean {
  const rel = relative(root, path)
  return rel === '' || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep))
}

export async function manageSkills(operation: Operation, options: SkillOptions, version: string, allowInteractive: boolean, signal: AbortSignal): Promise<Result> {
  const files = bundle()
  const current = digest(files)
  const record: RecordFile = { schema: 1, source, version, digest: current }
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
    const item = inspect(target, current)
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
    const changed = await change(target, operation, files, record, signal)
    const after = inspect(target, current)
    const result = { ...after, action: changed.action, ...(item.installedVersion === undefined ? {} : { previousVersion: item.installedVersion }) }
    if (changed.error !== undefined) {
      report({ ...result, code: codeOf(changed.error) ?? 'CTL_SKILL_IO', message: messageOf(changed.error) }, codeOf(changed.error) === 'CTL_SKILL_CONFLICT' ? 1 : 4)
    } else if (after.state !== (operation === 'uninstall' ? 'not-installed' : 'up-to-date')) {
      report({ ...result, code: after.code ?? 'CTL_SKILL_READBACK', message: after.message ?? 'Skill publication completed but its current state could not be confirmed.' }, 4)
    } else report(result)
  }
  return { kind: exit === 4 ? 'unavailable' : exit === 1 ? 'rejected' : 'ok', value: { name, version, items } }
}
