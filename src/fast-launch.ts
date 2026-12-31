import { createHash, randomBytes } from 'node:crypto'
import {
  closeSync,
  constants,
  fstatSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeSync,
} from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import semver from 'semver'
import { configPath, type HostTarget, type SelectedConfig } from './config.js'
import type { Delegation } from './delegation.js'
import { launcherNodeVersion, manifest, profileEnvironment, profileInstallation, SDK, type Runtime } from './discovery.js'
import { codeOf } from './errors.js'
import { interactive } from './profiles.js'

export const QUALIFIED_DSH_VERSIONS = new Set(['0.4.0-rc.2'])
export const QUALIFIED_PITUI_VERSIONS = new Set(['0.8.0'])
export const QUALIFIED_NODE_VERSIONS = new Set(['24.22.3'])

const FAST_LAUNCH_RETAINED_HINT = 'dsh-pi-ctl: fast startup retained custom or user-patched rows; if a custom plugin fails to start, retry with: dsh-pi-ctl --no-fast (keeping your original arguments).\n'
const MAX_MANAGED_OVERLAY_BYTES = 512 * 1024
const SHA256_PATTERN = /^[0-9a-f]{64}$/u
const SOURCE_DSH_DEPENDENCY = /^(?:workspace:|link:|file:|portal:|patch:)/iu
const NON_RELEASE_DEPENDENCY = /^(?:file:|link:|workspace:|portal:|patch:|git(?:\+[a-z]+)?:|https?:|github:|npm:)/iu

export type ParsedLocalTuiFastArgs =
  | { readonly eligible: true; readonly userOverlayPaths: readonly string[] }
  | { readonly eligible: false }

export function parseLocalTuiFastArgs(args: readonly string[], cwd: string = process.cwd()): ParsedLocalTuiFastArgs {
  const userOverlayPaths: string[] = []
  let i = 0
  while (i < args.length) {
    const token = args[i]!
    if (token === '--patch') {
      if (i + 1 >= args.length) return { eligible: false }
      const value = args[i + 1]!
      if (value === '' || value.includes('\0') || value.startsWith('-')) return { eligible: false }
      userOverlayPaths.push(resolve(cwd, value))
      i += 2
      continue
    }
    if (token.startsWith('--patch=')) {
      const value = token.slice('--patch='.length)
      if (value === '' || value.includes('\0')) return { eligible: false }
      userOverlayPaths.push(resolve(cwd, value))
      i += 1
      continue
    }
    break
  }
  let hasContinue = false
  let hasSession = false
  while (i < args.length) {
    const token = args[i]!
    if (token === '-c' || token === '--continue') {
      hasContinue = true
      i += 1
      continue
    }
    if (token === '--session') {
      hasSession = true
      if (i + 1 < args.length && !args[i + 1]!.startsWith('-')) i += 2
      else i += 1
      continue
    }
    if (token.startsWith('--session=')) {
      hasSession = true
      i += 1
      continue
    }
    if (token === '--preset') {
      if (i + 1 >= args.length || args[i + 1] === '' || args[i + 1]!.startsWith('-')) return { eligible: false }
      i += 2
      continue
    }
    if (token.startsWith('--preset=')) {
      if (token.slice('--preset='.length) === '') return { eligible: false }
      i += 1
      continue
    }
    return { eligible: false }
  }
  if (hasContinue && hasSession) return { eligible: false }
  return { eligible: true, userOverlayPaths }
}

function isQualifiedReleaseDependencySpec(depSpec: unknown): depSpec is string {
  if (typeof depSpec !== 'string') return false
  const trimmed = depSpec.trim()
  if (trimmed === '') return false
  if (NON_RELEASE_DEPENDENCY.test(trimmed) || /^[./\\~]/u.test(trimmed)) return false
  return semver.validRange(trimmed) !== null
}

function strictlyInside(root: string, candidate: string): boolean {
  const rel = relative(root, candidate)
  return rel !== '' && rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel)
}

export class FastLaunchCacheError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'FastLaunchCacheError'
  }
}

export function managedOverlayCacheDir(env: NodeJS.ProcessEnv = process.env): string {
  return join(dirname(configPath({}, env)), 'startup-overlays', 'v1')
}

function verifyExistingOverlayFile(targetPath: string, expectedBytes: Buffer): 'missing' | 'match' {
  let fd: number
  try {
    fd = openSync(targetPath, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
  } catch (error) {
    if (codeOf(error) === 'ENOENT') return 'missing'
    throw new FastLaunchCacheError('managed overlay cache conflict')
  }
  try {
    const stat = fstatSync(fd)
    const ownerOnly = process.platform === 'win32' || typeof process.getuid !== 'function'
      ? true
      : stat.uid === process.getuid() && (stat.mode & 0o077) === 0
    if (!stat.isFile() || !ownerOnly || stat.size !== expectedBytes.length || stat.size > MAX_MANAGED_OVERLAY_BYTES) {
      throw new FastLaunchCacheError('managed overlay cache conflict')
    }
    const bytes = readFileSync(fd)
    if (Buffer.compare(bytes, expectedBytes) !== 0) throw new FastLaunchCacheError('managed overlay cache conflict')
  } finally {
    closeSync(fd)
  }
  try {
    if (realpathSync(targetPath) !== targetPath) throw new FastLaunchCacheError('managed overlay cache conflict')
  } catch (error) {
    if (error instanceof FastLaunchCacheError) throw error
    throw new FastLaunchCacheError('managed overlay cache conflict')
  }
  return 'match'
}

export function publishManagedOverlay(
  filename: string,
  content: string,
  env: NodeJS.ProcessEnv = process.env,
): { readonly path: string; readonly reused: boolean } {
  const v1Dir = managedOverlayCacheDir(env)
  const overlaysDir = dirname(v1Dir)
  const ctlDir = dirname(overlaysDir)
  try {
    mkdirSync(dirname(ctlDir), { recursive: true })
  } catch {
    throw new FastLaunchCacheError('failed to prepare managed overlay cache')
  }
  for (const dir of [ctlDir, overlaysDir, v1Dir]) {
    try {
      mkdirSync(dir, { mode: 0o700 })
    } catch (error) {
      if (codeOf(error) !== 'EEXIST') throw new FastLaunchCacheError('failed to prepare managed overlay cache')
    }
    let stat
    try {
      stat = lstatSync(dir)
    } catch {
      throw new FastLaunchCacheError('failed to inspect managed overlay cache')
    }
    if (!stat.isDirectory() || stat.isSymbolicLink()) {
      throw new FastLaunchCacheError('managed overlay cache directory is not a regular directory')
    }
    if (process.platform !== 'win32' && typeof process.getuid === 'function'
      && (stat.uid !== process.getuid() || (stat.mode & 0o077) !== 0)) {
      throw new FastLaunchCacheError('unsafe managed overlay cache permissions')
    }
  }
  let canonicalV1Dir: string
  try {
    canonicalV1Dir = realpathSync(v1Dir)
  } catch {
    throw new FastLaunchCacheError('failed to inspect managed overlay cache')
  }
  if (basename(canonicalV1Dir) !== 'v1'
    || basename(dirname(canonicalV1Dir)) !== 'startup-overlays'
    || basename(dirname(dirname(canonicalV1Dir))) !== 'dsh-pi-ctl') {
    throw new FastLaunchCacheError('managed overlay cache directory is not a regular directory')
  }
  const targetPath = join(canonicalV1Dir, filename)
  const expectedBytes = Buffer.from(content, 'utf8')
  if (verifyExistingOverlayFile(targetPath, expectedBytes) === 'match') return { path: targetPath, reused: true }

  const tempPath = join(canonicalV1Dir, '.tmp-' + process.pid + '-' + randomBytes(8).toString('hex'))
  let fd: number | undefined
  try {
    try {
      fd = openSync(tempPath, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0), 0o600)
    } catch {
      throw new FastLaunchCacheError('failed to publish managed overlay')
    }
    try {
      let offset = 0
      while (offset < expectedBytes.length) {
        offset += writeSync(fd, expectedBytes, offset, expectedBytes.length - offset)
      }
    } catch {
      throw new FastLaunchCacheError('failed to publish managed overlay')
    } finally {
      closeSync(fd)
      fd = undefined
    }
    try {
      linkSync(tempPath, targetPath)
    } catch (error) {
      if (codeOf(error) === 'EEXIST') {
        if (verifyExistingOverlayFile(targetPath, expectedBytes) === 'match') return { path: targetPath, reused: true }
        throw new FastLaunchCacheError('managed overlay cache conflict')
      }
      throw new FastLaunchCacheError('failed to publish managed overlay')
    }
    try {
      if (realpathSync(targetPath) !== targetPath) throw new FastLaunchCacheError('managed overlay cache conflict')
    } catch (error) {
      if (error instanceof FastLaunchCacheError) throw error
      throw new FastLaunchCacheError('managed overlay cache conflict')
    }
    return { path: targetPath, reused: false }
  } finally {
    if (fd !== undefined) closeSync(fd)
    rmSync(tempPath, { force: true })
  }
}

export interface PrepareFastTuiLaunchInput {
  readonly route: Delegation
  readonly config: SelectedConfig
  readonly target: HostTarget
  readonly runtime: Runtime
  readonly env?: NodeJS.ProcessEnv
  readonly cwd?: string
  readonly isTTY?: boolean
  readonly platform?: NodeJS.Platform
  readonly arch?: string
  readonly nodeVersion?: string
  readonly writeStderr?: (text: string) => void
}

export type FastTuiLaunchResult =
  | { readonly kind: 'full'; readonly runtime: Runtime }
  | { readonly kind: 'fast'; readonly runtime: Runtime; readonly overlayPath: string; readonly reused: boolean }

interface ProjectionInput {
  readonly installAnchor: string
  readonly dshHome: string
  readonly profileName: string
  readonly profileDir: string
  readonly pituiPackageRoot: string
  readonly userOverlayPaths: readonly string[]
  readonly platform: NodeJS.Platform
}

type ComputeProjection = (input: ProjectionInput) => unknown

export async function prepareFastTuiLaunch(input: PrepareFastTuiLaunchInput): Promise<FastTuiLaunchResult> {
  const { route, config, target, runtime } = input
  const env = input.env ?? process.env
  const cwd = input.cwd ?? process.cwd()
  const platform = input.platform ?? process.platform
  const arch = input.arch ?? process.arch
  const isTTY = input.isTTY ?? interactive(false)
  const writeStderr = input.writeStderr ?? ((text: string) => { process.stderr.write(text) })
  const full: FastTuiLaunchResult = { kind: 'full', runtime }
  const diagnostic = (category: string): void => {
    writeStderr(`dsh-pi-ctl: fast startup unavailable (${category}); continuing with full launch.\n`)
  }

  if (route.entry !== 'tui' || target.kind !== 'local') return full
  if (isTTY !== true) return full
  if (!(platform === 'darwin' || (platform === 'linux' && arch === 'x64'))) return full
  if (!QUALIFIED_DSH_VERSIONS.has(runtime.dshVersion)) return full
  const parsedArgs = parseLocalTuiFastArgs(route.args, cwd)
  if (!parsedArgs.eligible) return full
  let nodeVersion: string
  if (input.nodeVersion !== undefined) nodeVersion = input.nodeVersion
  else {
    try {
      nodeVersion = launcherNodeVersion(config, runtime)
    } catch {
      return full
    }
  }
  if (!QUALIFIED_NODE_VERSIONS.has(nodeVersion)) return full

  let environment: Awaited<ReturnType<typeof profileEnvironment>>
  let local: ReturnType<typeof profileInstallation>
  let installation: NonNullable<ReturnType<typeof profileInstallation>['installation']>
  let pituiPackageRoot: string
  try {
    const dshPkg = manifest(runtime.dshAnchor)
    if (Object.values(dshPkg.dependencies ?? {}).some(spec => SOURCE_DSH_DEPENDENCY.test(spec))) return full
    environment = await profileEnvironment(config, runtime)
    local = profileInstallation(environment, config.profile)
    if (!local.declared || !local.enabled || local.installation === undefined) return full
    installation = local.installation
    const profilePkg = environment.readProfileManifest('dsh-pi-ctl', local.profileDir)
    if (!isQualifiedReleaseDependencySpec(profilePkg.dependencies?.[SDK])) return full
    pituiPackageRoot = dirname(installation.sdkManifest)
    if (realpathSync(installation.profileRequire.resolve(SDK + '/package.json')) !== installation.sdkManifest) return full
    const realNodeModules = realpathSync(join(local.profileDir, 'node_modules'))
    if (!strictlyInside(realNodeModules, pituiPackageRoot)) return full
    const pituiPkg = manifest(installation.sdkManifest)
    if (pituiPkg.name !== SDK || pituiPkg.version !== installation.sdkVersion
      || !QUALIFIED_PITUI_VERSIONS.has(installation.sdkVersion)) return full
    const caps = pituiPkg.dshPiTuiInternalCapabilities
    if (caps === null || typeof caps !== 'object'
      || caps.supervisorFastOverlay !== 1 || caps.osc7577ManagedOverlayHandoff !== 1) return full
  } catch {
    return full
  }

  let entry: string
  let mod: Record<string, unknown>
  try {
    entry = realpathSync(installation.profileRequire.resolve(SDK + '/supervisor-overlay'))
    if (!strictlyInside(pituiPackageRoot, entry)) {
      diagnostic('helper-import')
      return full
    }
    mod = await import(pathToFileURL(entry).href) as Record<string, unknown>
  } catch {
    diagnostic('helper-import')
    return full
  }
  if (mod.SUPERVISOR_OVERLAY_SCHEMA_VERSION !== 1 || typeof mod.computeSupervisorOverlayProjection !== 'function') {
    diagnostic('helper-import')
    return full
  }

  let projection: unknown
  try {
    const compute = mod.computeSupervisorOverlayProjection as ComputeProjection
    projection = compute({
      installAnchor: runtime.dshAnchor,
      dshHome: environment.dshHome,
      profileName: config.profile,
      profileDir: local.profileDir,
      pituiPackageRoot,
      userOverlayPaths: parsedArgs.userOverlayPaths,
      platform,
    })
  } catch {
    diagnostic('projection')
    return full
  }
  if (typeof projection !== 'object' || projection === null) {
    diagnostic('overlay-validation')
    return full
  }
  const result = projection as Record<string, unknown>
  if (result.kind === 'ineligible') return full
  if (result.kind !== 'eligible') {
    diagnostic('overlay-validation')
    return full
  }
  const { schemaVersion, dshVersion, pituiVersion, filename, sha256, content, retainedUnknownIds, protectedUserTouchedIds } = result
  if (schemaVersion !== 1
    || dshVersion !== runtime.dshVersion
    || pituiVersion !== installation.sdkVersion
    || typeof sha256 !== 'string' || !SHA256_PATTERN.test(sha256)
    || typeof content !== 'string' || content.length === 0
    || Buffer.byteLength(content, 'utf8') > MAX_MANAGED_OVERLAY_BYTES
    || createHash('sha256').update(content, 'utf8').digest('hex') !== sha256
    || typeof filename !== 'string'
    || filename !== `v1-dsh-${dshVersion}-pitui-${pituiVersion}-${sha256}.json`
    || !Array.isArray(retainedUnknownIds) || !Array.isArray(protectedUserTouchedIds)) {
    diagnostic('overlay-validation')
    return full
  }

  let published: { readonly path: string; readonly reused: boolean }
  try {
    published = publishManagedOverlay(filename, content, env)
  } catch {
    diagnostic('cache')
    return full
  }
  if (retainedUnknownIds.length > 0 || protectedUserTouchedIds.length > 0) {
    writeStderr(FAST_LAUNCH_RETAINED_HINT)
  }
  return { kind: 'fast', runtime, overlayPath: published.path, reused: published.reused }
}
