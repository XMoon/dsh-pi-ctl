import { randomBytes } from 'node:crypto'
import {
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { configPath, type HostTarget, type SelectedConfig } from './config.js'
import type { Delegation } from './delegation.js'
import { profileEnvironment, profileInstallation, SDK, type Runtime } from './discovery.js'
import { codeOf } from './errors.js'
import { interactive } from './profiles.js'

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

export class FastLaunchCacheError extends Error {
  readonly code: string

  constructor(code: string, message = code, options?: ErrorOptions) {
    super(message, options)
    this.name = 'FastLaunchCacheError'
    this.code = code
  }
}

function cacheError(error: unknown, fallback: string, message: string): FastLaunchCacheError {
  const code = codeOf(error)
  const safe = code !== undefined && /^[A-Za-z0-9_-]+$/.test(code) ? code.toLowerCase() : fallback
  return new FastLaunchCacheError(safe, message, { cause: error })
}

export function managedOverlayCacheDir(env: NodeJS.ProcessEnv = process.env): string {
  return join(dirname(configPath({}, env)), 'startup-overlays', 'v1')
}

function existingOverlayMatches(targetPath: string, expectedBytes: Buffer): boolean {
  let stat
  try {
    stat = statSync(targetPath)
  } catch (error) {
    if (codeOf(error) === 'ENOENT') return false
    throw cacheError(error, 'inspect', 'failed to inspect managed overlay cache')
  }
  // The PiTUI overlay verifier rejects POSIX group/world-writable overlay
  // files; reusing one would loop fast startup through reuse -> rejection.
  const unsafeWriteBits = process.platform !== 'win32' && typeof process.getuid === 'function'
    && (stat.mode & 0o022) !== 0
  if (!stat.isFile() || unsafeWriteBits || stat.size !== expectedBytes.length) return false
  let bytes: Buffer
  try {
    bytes = readFileSync(targetPath)
  } catch {
    return false
  }
  return Buffer.compare(bytes, expectedBytes) === 0
}

export function publishManagedOverlay(
  filename: string,
  content: string,
  env: NodeJS.ProcessEnv = process.env,
): { readonly path: string; readonly reused: boolean } {
  const v1Dir = managedOverlayCacheDir(env)
  try {
    mkdirSync(v1Dir, { recursive: true, mode: 0o700 })
  } catch (error) {
    throw cacheError(error, 'prepare', 'failed to prepare managed overlay cache')
  }
  let dirStat
  try {
    dirStat = statSync(v1Dir)
  } catch (error) {
    throw cacheError(error, 'inspect', 'failed to inspect managed overlay cache')
  }
  const unsafeWriteBits = process.platform !== 'win32' && typeof process.getuid === 'function'
    && (dirStat.mode & 0o022) !== 0
  if (!dirStat.isDirectory() || unsafeWriteBits) {
    throw new FastLaunchCacheError('unsafe-permissions', 'unsafe managed overlay cache permissions')
  }
  let canonicalV1Dir: string
  try {
    canonicalV1Dir = realpathSync(v1Dir)
  } catch (error) {
    throw cacheError(error, 'inspect', 'failed to inspect managed overlay cache')
  }
  const targetPath = join(canonicalV1Dir, filename)
  const expectedBytes = Buffer.from(content, 'utf8')
  if (existingOverlayMatches(targetPath, expectedBytes)) return { path: targetPath, reused: true }

  const tempPath = join(canonicalV1Dir, '.tmp-' + process.pid + '-' + randomBytes(8).toString('hex'))
  try {
    writeFileSync(tempPath, expectedBytes, { mode: 0o600, flag: 'wx' })
    renameSync(tempPath, targetPath)
    return { path: targetPath, reused: false }
  } catch (error) {
    throw cacheError(error, 'publish', 'failed to publish managed overlay')
  } finally {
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

interface ProjectionResult {
  readonly kind: string
  readonly reason?: string
  readonly filename?: string
  readonly content?: string
}

type ComputeProjection = (input: ProjectionInput) => ProjectionResult

export async function prepareFastTuiLaunch(input: PrepareFastTuiLaunchInput): Promise<FastTuiLaunchResult> {
  const { route, config, target, runtime } = input
  const env = input.env ?? process.env
  const cwd = input.cwd ?? process.cwd()
  const platform = input.platform ?? process.platform
  const isTTY = input.isTTY ?? interactive(false)
  const writeStderr = input.writeStderr ?? ((text: string) => { process.stderr.write(text) })
  const full: FastTuiLaunchResult = { kind: 'full', runtime }
  const diagnostic = (category: string, error?: unknown): void => {
    const rawCode = error === undefined ? undefined : codeOf(error)
    const code = rawCode !== undefined && /^[A-Za-z0-9_-]{1,64}$/.test(rawCode) ? rawCode.toLowerCase() : undefined
    writeStderr(`dsh-pi-ctl: fast startup unavailable (${code === undefined ? category : `${category}:${code}`}); continuing with full launch.\n`)
  }
  const skipped = (reason: string): FastTuiLaunchResult => {
    if (env.DSH_PI_CTL_DEBUG === '1') {
      writeStderr(`dsh-pi-ctl: fast startup skipped (${reason}); continuing with full launch.\n`)
    }
    return full
  }

  if (route.entry !== 'tui') return skipped('route')
  if (target.kind !== 'local') return skipped('target')
  if (isTTY !== true) return skipped('non-tty')
  if (!(platform === 'darwin' || platform === 'linux' || platform === 'win32')) return skipped('platform')
  const parsedArgs = parseLocalTuiFastArgs(route.args, cwd)
  if (!parsedArgs.eligible) return skipped('args')

  let environment: Awaited<ReturnType<typeof profileEnvironment>>
  let local: ReturnType<typeof profileInstallation>
  let installation: NonNullable<ReturnType<typeof profileInstallation>['installation']>
  try {
    environment = await profileEnvironment(config, runtime)
    local = profileInstallation(environment, config.profile)
  } catch (error) {
    diagnostic('profile', error)
    return full
  }
  if (!local.declared) return skipped('undeclared')
  if (!local.enabled) return skipped('disabled')
  if (local.installation === undefined) return skipped('not-installed')
  installation = local.installation
  const pituiPackageRoot = dirname(installation.sdkManifest)
  const caps = installation.sdkPackage.dshPiTuiInternalCapabilities
  if (caps === null || typeof caps !== 'object' || caps.supervisorFastOverlay !== 1) return skipped('capability')

  let entry: string
  let mod: Record<string, unknown>
  try {
    entry = installation.profileRequire.resolve(SDK + '/supervisor-overlay')
    mod = await import(pathToFileURL(entry).href) as Record<string, unknown>
  } catch (error) {
    diagnostic('helper-import', error)
    return full
  }
  if (mod.SUPERVISOR_OVERLAY_SCHEMA_VERSION !== 1 || typeof mod.computeSupervisorOverlayProjection !== 'function') {
    diagnostic('helper-import')
    return full
  }

  let result: ProjectionResult
  try {
    const compute = mod.computeSupervisorOverlayProjection as ComputeProjection
    result = compute({
      installAnchor: runtime.dshAnchor,
      dshHome: environment.dshHome,
      profileName: config.profile,
      profileDir: local.profileDir,
      pituiPackageRoot,
      userOverlayPaths: parsedArgs.userOverlayPaths,
      platform,
    })
  } catch (error) {
    diagnostic('projection', error)
    return full
  }
  if (result.kind === 'ineligible') {
    const reason = typeof result.reason === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(result.reason)
      ? result.reason
      : 'projection-ineligible'
    return skipped(reason)
  }
  if (result.kind !== 'eligible'
    || typeof result.filename !== 'string' || result.filename === ''
    || typeof result.content !== 'string' || result.content === '') {
    diagnostic('overlay-validation')
    return full
  }
  const { filename, content } = result

  let published: { readonly path: string; readonly reused: boolean }
  try {
    published = publishManagedOverlay(filename, content, env)
  } catch (error) {
    diagnostic('cache', error)
    return full
  }
  return { kind: 'fast', runtime, overlayPath: published.path, reused: published.reused }
}
