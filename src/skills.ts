import { createHash, randomUUID } from 'node:crypto'
import { lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmdirSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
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
const bundleRoot = fileURLToPath(new URL('../skills/dsh-pi-ctl/', import.meta.url))
const bundlePath = join(bundleRoot, skillFile)
const agents = ['universal', 'claude-code'] as const
type Agent = typeof agents[number]
type Operation = 'status' | 'install' | 'update' | 'uninstall'
type State = 'not-installed' | 'up-to-date' | 'outdated' | 'modified' | 'unmanaged' | 'error'
type Action = 'installed' | 'updated' | 'uninstalled' | 'unchanged' | 'skipped' | 'failed'
export type SkillOptions = { agent?: string[]; scope?: string; dir?: string }
type Target = { agent: Agent | 'custom'; scope: 'user' | 'project' | 'custom'; path: string }
type Item = Target & { state: State; installedVersion?: string; action?: Action; code?: string; message?: string }
type RecordFile = { schema: 1; source: typeof source; version: string; sha256: string }
type MarkerRecord = { version: string; sha256: string } | { version: string; digest: string }

const sha = (bytes: Uint8Array | string): string => createHash('sha256').update(bytes).digest('hex')

function bundle(): { bytes: Buffer; text: string } {
  try {
    const bytes = readFileSync(bundlePath)
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
    return { bytes, text }
  } catch (error) {
    throw new CliError('CTL_SKILL_BUNDLE', `Invalid bundled skill: ${messageOf(error)}`)
  }
}

export function showSkill(path: string | undefined, list: boolean, json: boolean): Result | string {
  if (list && path !== undefined) throw inputError('Choose a file or --files, not both.')
  const { text } = bundle()
  if (list) return { kind: 'ok', value: { name, files: [skillFile] } }
  const requested = path ?? skillFile
  if (requested.includes('\\') || requested.includes('\0') || requested.split('/').some(part => part === '' || part === '.' || part === '..')) {
    throw inputError('Expected a relative file path from skills show --files.')
  }
  if (requested !== skillFile) throw inputError(`No bundled skill file: ${requested}. Use skills show --files.`)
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

function readRecord(path: string): MarkerRecord | undefined {
  const stat = lstatSync(path, { throwIfNoEntry: false })
  if (!stat?.isFile()) return undefined
  let value: unknown
  try { value = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(readFileSync(path))) } catch { return undefined }
  if (typeof value !== 'object' || value === null) return undefined
  const record = value as Partial<RecordFile>
  if (record.schema !== 1 || record.source !== source || typeof record.version !== 'string' || !record.version) return undefined
  const sha256 = typeof record.sha256 === 'string' && /^[a-f0-9]{64}$/.test(record.sha256)
  const digest = typeof (record as { digest?: unknown }).digest === 'string' && /^[a-f0-9]{64}$/.test((record as { digest: string }).digest)
  if (sha256 === digest) return undefined
  return sha256 ? { version: record.version, sha256: record.sha256! } : { version: record.version, digest: (record as { digest: string }).digest }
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
    const entries = readdirSync(target.path)
    if (entries.some(entry => entry !== skillFile && entry !== marker)) return { ...target, state: 'unmanaged' }
    const skill = join(target.path, skillFile)
    const skillStat = lstatSync(skill, { throwIfNoEntry: false })
    if (!skillStat?.isFile()) return { ...target, state: 'unmanaged' }
    const bytes = readFileSync(skill)
    const actual = sha(bytes)
    const recordedDigest = 'sha256' in record ? record.sha256 : record.digest
    const currentDigest = 'sha256' in record ? actual : sha(JSON.stringify([[skillFile, Boolean(skillStat.mode & 0o111), actual]]))
    const state = currentDigest !== recordedDigest ? 'modified' : actual === current ? 'up-to-date' : 'outdated'
    return { ...target, state, installedVersion: record.version }
  } catch (error) {
    return errorItem(target, error)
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

function change(target: Target, operation: Exclude<Operation, 'status'>, bytes: Buffer, record: RecordFile, signal: AbortSignal): Action {
  if (signal.aborted) throw inputError('Interrupted before skill change.')
  const skill = join(target.path, skillFile)
  const recordPath = join(target.path, marker)
  if (operation === 'uninstall') {
    unlinkSync(skill)
    unlinkSync(recordPath)
    rmdirSync(target.path)
    return 'uninstalled'
  }
  if (operation === 'install') {
    mkdirSync(dirname(target.path), { recursive: true })
    mkdirSync(target.path)
  }
  atomicWrite(skill, bytes)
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
  const { bytes } = bundle()
  const current = sha(bytes)
  const record: RecordFile = { schema: 1, source, version, sha256: current }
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
    try {
      const action = change(target, operation, bytes, record, signal)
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
