import { accessSync, constants, readFileSync, realpathSync, statSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import semver from 'semver'
import type * as NativeSdk from '@xmoon76/dsh-pi-tui/native-client'
import { type Config, type SelectedConfig } from './config.js'
import { CliError, codeOf, messageOf } from './errors.js'

const DSH = '@deepseek-ai/dsh'
export const SDK = '@xmoon76/dsh-pi-tui'

export interface PackageManifest {
  name?: string
  version?: string
  bin?: Record<string, string>
  dependencies?: Record<string, string>
  dsh?: { profile?: { bundles?: string[] } }
  dshPiTuiInternalCapabilities?: Record<string, unknown>
}

export function manifest(path: string): PackageManifest {
  return JSON.parse(readFileSync(path, 'utf8')) as PackageManifest
}

function executable(name: string): string | undefined {
  if (process.env.PATH === undefined) return undefined
  const names = process.platform === 'win32'
    ? (process.env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean).map(ext => name + ext.toLowerCase())
    : [name]
  for (const dir of process.env.PATH.split(delimiter)) {
    for (const filename of names) {
      const candidate = resolve(dir, filename)
      try {
        if (statSync(candidate).isFile()) {
          accessSync(candidate, constants.X_OK)
          return candidate
        }
      } catch {
        // PATH entries need not exist or be executable.
      }
    }
  }
}

function packageAnchor(entry: string): string {
  const anchor = realpathSync(createRequire(entry).resolve(DSH + '/package.json'))
  const pkg = manifest(anchor)
  if (pkg.name !== DSH || typeof pkg.bin?.dsh !== 'string') throw new Error('Invalid DSH package manifest')
  const bin = realpathSync(join(dirname(anchor), pkg.bin.dsh))
  if (entry === bin) return anchor

  // Shell shims must reference the exact relative package bin. Do not accept
  // a nearby package simply because Node can resolve it.
  const script = readFileSync(entry, 'utf8')
  const header = /^# (?:aube-bin-shim v2 target=|cmd-shim-target=)([^\r\n]+)$/m.exec(script)?.[1]
  const referenced = header !== undefined ? [header] : script.split('\n')
    .filter(line => !line.trimStart().startsWith('#'))
    .flatMap(line => [...line.matchAll(
      /(["'])\$basedir\/([^"'\r\n]+)\1|(["'])\$\(dirname (?:"\$0"|'\$0'|\$0)\)\/([^"'\r\n]+)\3/g,
    )].map(match => match[2] ?? match[4]!))
  const valid = referenced.filter(target => target.trim() !== '' && !isAbsolute(target) && !/[\u0000-\u001f\u007f]/.test(target))
  if (!script.includes('\0') && valid.some(target => {
    try { return realpathSync(resolve(dirname(entry), target)) === bin } catch { return false }
  })) return anchor
  throw new Error('Unrecognized DSH launcher; configure dsh_anchor with the installed DSH package.json')
}

// Windows .cmd files cannot be spawned without a shell. Bind the wrapper's
// relative reference to the installed package bin, not just a nearby package.
function windowsWrapper(wrapper: string) {
  const script = readFileSync(wrapper, 'utf8').replace(/\r\n/g, '\n').trimEnd()
  const candidates = [...script.matchAll(/"(?:%dp0%|%~dp0)\\([^"\r\n]+)"/gi)].map(match => match[1]!)
  const valid = candidates.filter(target => target.trim() !== '' && !isAbsolute(target) && !/[%!\r\n]/.test(target))
  if (valid.length === 0) throw new Error('Unrecognized Windows DSH launcher; configure dsh_anchor')
  const anchor = realpathSync(createRequire(wrapper).resolve(DSH + '/package.json'))
  const pkg = manifest(anchor)
  if (pkg.name !== DSH || typeof pkg.bin?.dsh !== 'string') throw new Error('Invalid DSH package manifest')
  const bin = realpathSync(join(dirname(anchor), pkg.bin.dsh))
  if (!valid.some(target => {
    try { return realpathSync(resolve(dirname(wrapper), target)) === bin } catch { return false }
  })) throw new Error('Windows DSH launcher target does not match its package; configure dsh_anchor')
  return { anchor, bin, aube: script.includes('\\.mise\\node_modules') }
}

export interface Runtime {
  dshAnchor: string
  dshVersion: string
  launcher: string
  entry: string
  windows?: { wrapper: string; mise?: string; aube: boolean }
}

function windowsLauncher(launcher: string) {
  const entry = realpathSync(launcher)
  let wrapper = entry
  let mise: string | undefined
  if (basename(entry).toLowerCase() === 'dsh.exe') {
    mise = executable('mise')
    if (!mise || !mise.toLowerCase().endsWith('.exe')) {
      throw new Error('Unrecognized Windows DSH executable; configure dsh_anchor')
    }
    const query = (args: string[]) => execFileSync(mise!, args, { encoding: 'utf8', timeout: 15_000 }).trim()
    if (query(['which', 'dsh', '--plugin']) !== 'npm:' + DSH) throw new Error('Unrecognized mise DSH provider; configure dsh_anchor')
    const selected = query(['which', 'dsh'])
    wrapper = realpathSync(basename(selected).toLowerCase() === 'dsh' ? selected + '.cmd' : selected)
  }
  if (basename(wrapper).toLowerCase() !== 'dsh.cmd') throw new Error('Unrecognized Windows DSH launcher; configure dsh_anchor')
  const { anchor, bin, aube } = windowsWrapper(wrapper)
  return { anchor, entry: bin, windows: { wrapper, mise, aube } }
}

export function locateRuntime(config: Config): Runtime {
  let entry: string
  let anchor: string
  let launcher: string
  let windows: Runtime['windows']
  if (config.dshAnchor !== undefined) {
    anchor = realpathSync(config.dshAnchor)
    const pkg = manifest(anchor)
    if (typeof pkg.bin?.dsh !== 'string') throw new Error('Invalid DSH package manifest')
    entry = realpathSync(join(dirname(anchor), pkg.bin.dsh))
    launcher = entry
  } else {
    const found = executable('dsh')
    if (found === undefined) throw new Error('No executable dsh found on PATH; configure dsh_anchor')
    launcher = found
    if (process.platform === 'win32') {
      ({ anchor, entry, windows } = windowsLauncher(launcher))
    } else {
      const realLauncher = realpathSync(launcher)
      const mise = resolveMisePosixBinary(launcher, realLauncher)
      entry = mise === undefined ? realLauncher
        : realpathSync(execFileSync(mise, ['which', 'dsh'], { encoding: 'utf8', timeout: 15_000 }).trim())
      anchor = packageAnchor(entry)
    }
  }
  const dsh = manifest(anchor)
  if (basename(anchor) !== 'package.json' || dsh.name !== DSH || typeof dsh.version !== 'string') throw new Error('Invalid DSH package manifest')
  return { dshAnchor: anchor, dshVersion: dsh.version, launcher, entry, ...(windows === undefined ? {} : { windows }) }
}

function resolveMisePosixBinary(launcher: string, realLauncher: string): string | undefined {
  if (realLauncher !== launcher && basename(realLauncher) === 'mise') return realLauncher
  let script: string
  try { script = readFileSync(launcher, 'utf8') } catch { return undefined }
  if (!script.startsWith('#!') || script.includes('\0')
    || !/(?:^|\n)\s*exec\s+(?:mise\b|["']?\$(?:\{MISE_BIN\}|MISE_BIN)["']?)/.test(script)) return undefined
  return executable('mise')
}

// Known Windows wrappers prefer a sibling node.exe; otherwise use the
// selected launcher's Node resolution. No arbitrary batch execution.
export function windowsNode(runtime: NonNullable<Runtime['windows']>): { file: string; sibling: boolean } {
  const sibling = join(dirname(runtime.wrapper), 'node.exe')
  try {
    if (statSync(sibling).isFile()) return { file: sibling, sibling: true }
  } catch (error) {
    if (codeOf(error) !== 'ENOENT') throw error
  }
  const file = runtime.mise
    ? execFileSync(runtime.mise, ['exec', '--', 'node', '-p', 'process.execPath'], { encoding: 'utf8', timeout: 15_000 }).trim()
    : executable('node')
  if (!file || !file.toLowerCase().endsWith('.exe')) throw new Error('No Windows Node executable available to the selected DSH launcher')
  return { file, sibling: false }
}

// The supported package-manager wrappers prefer an executable sibling node;
// otherwise their shebang/exec resolves node on PATH. An explicit anchor
// is invoked with the current Node executable.
export function launcherNodeVersion(config: Config, runtime: ReturnType<typeof locateRuntime>): string {
  if (config.dshAnchor !== undefined) return process.versions.node
  if (runtime.windows) return execFileSync(windowsNode(runtime.windows).file, ['-p', 'process.versions.node'], { encoding: 'utf8', timeout: 15_000 }).trim()
  const sibling = join(dirname(runtime.entry), 'node')
  let node = executable('node')
  if (basename(runtime.entry) === 'dsh' && basename(dirname(runtime.entry)) === '.bin') {
    try {
      accessSync(sibling, constants.X_OK)
      if (statSync(sibling).isFile()) {
        if (realpathSync(sibling) === realpathSync(process.execPath)) return process.versions.node
        return execFileSync(sibling, ['-p', 'process.versions.node'], { encoding: 'utf8', timeout: 15_000 }).trim()
      }
    } catch (error) {
      if (codeOf(error) !== 'ENOENT' && codeOf(error) !== 'EACCES') throw error
    }
  }
  const realLauncher = realpathSync(runtime.launcher)
  const mise = resolveMisePosixBinary(runtime.launcher, realLauncher)
  if (mise !== undefined) return execFileSync(mise, ['exec', '--', 'node', '-p', 'process.versions.node'], { encoding: 'utf8', timeout: 15_000 }).trim()
  if (!node) throw new Error('No Node executable available to the selected DSH launcher')
  if (realpathSync(node) === realpathSync(process.execPath)) return process.versions.node
  return execFileSync(node, ['-p', 'process.versions.node'], { encoding: 'utf8', timeout: 15_000 }).trim()
}

export async function profileEnvironment(config: Config, runtime = locateRuntime(config)) {
  const req = createRequire(runtime.dshAnchor)
  const load = (name: string) => import(pathToFileURL(req.resolve(name)).href)
  const { resolveDshHome } = await load('@deepseek-ai/dsh-home-paths')
  const { PROFILES_DIR, resolveProfileDir, readProfileManifest } = await load('@deepseek-ai/dsh-app-boot')
  return {
    ...runtime,
    dshHome: resolveDshHome(config.dshHome) as string,
    profilesDir: PROFILES_DIR as string,
    resolveProfileDir: resolveProfileDir as (name: string, home: string) => string,
    readProfileManifest: readProfileManifest as (bin: string, dir: string) => PackageManifest,
  }
}

export function installedPiTui(profileDir: string) {
  const profileRequire = createRequire(join(profileDir, 'package.json'))
  const sdkManifest = realpathSync(join(profileDir, 'node_modules', SDK, 'package.json'))
  const pkg = manifest(sdkManifest)
  if (pkg.name !== SDK || typeof pkg.version !== 'string') throw new Error('Invalid PiTUI package manifest')
  return { profileRequire, sdkManifest, sdkVersion: pkg.version }
}

function present(path: string): boolean {
  try { statSync(path); return true }
  catch (error) { if (codeOf(error) === 'ENOENT') return false; throw error }
}

export function profileInstallation(environment: Awaited<ReturnType<typeof profileEnvironment>>, name: string) {
  const profileDir = environment.resolveProfileDir(name, environment.dshHome)
  const profile = present(join(profileDir, 'package.json')) ? environment.readProfileManifest('dsh-pi-ctl', profileDir) : undefined
  const declared = Object.hasOwn(profile?.dependencies ?? {}, SDK)
  const bundles = profile?.dsh?.profile?.bundles
  const enabled = declared && Array.isArray(bundles) && bundles.includes(SDK)
  const installation = present(join(profileDir, 'node_modules', SDK, 'package.json')) ? installedPiTui(profileDir) : undefined
  return { environment, profileDir, declared, enabled, installation }
}

export type RemoteSdkFunction = 'attachRemoteNativeClient' | 'loginNativeRemote' | 'logoutNativeRemote'
export type DiscoveredSdk = Omit<typeof NativeSdk, RemoteSdkFunction> & Partial<Pick<typeof NativeSdk, RemoteSdkFunction>>

export interface Discovery {
  profile: string
  dshHome: string
  profileDir: string
  dshAnchor: string
  dshVersion: string
  sdkEntry: string
  sdkVersion: string
  apiVersion: 1 | 2
  sdk: DiscoveredSdk
}

export function requireRemoteAttach(discovery: Discovery): (typeof NativeSdk)['attachRemoteNativeClient'] {
  if (discovery.apiVersion !== 2 || typeof discovery.sdk.attachRemoteNativeClient !== 'function') {
    throw new CliError('CTL_SDK_CAPABILITY', 'Installed Native Client does not support Remote Host attach; Native API 2 with attachRemoteNativeClient is required.', 4)
  }
  return discovery.sdk.attachRemoteNativeClient
}

export function requireRemoteLogin(discovery: Discovery): (typeof NativeSdk)['loginNativeRemote'] {
  if (discovery.apiVersion !== 2 || typeof discovery.sdk.loginNativeRemote !== 'function') {
    throw new CliError('CTL_SDK_CAPABILITY', 'Installed Native Client does not support Remote Host login; Native API 2 with loginNativeRemote is required.', 4)
  }
  return discovery.sdk.loginNativeRemote
}

export function requireRemoteLogout(discovery: Discovery): (typeof NativeSdk)['logoutNativeRemote'] {
  if (discovery.apiVersion !== 2 || typeof discovery.sdk.logoutNativeRemote !== 'function') {
    throw new CliError('CTL_SDK_CAPABILITY', 'Installed Native Client does not support Remote Host logout; Native API 2 with logoutNativeRemote is required.', 4)
  }
  return discovery.sdk.logoutNativeRemote
}

export async function discover(config: SelectedConfig, inspected?: ReturnType<typeof profileInstallation>, mode: 'native' | 'login' | 'logout' = 'native'): Promise<Discovery> {
  try {
    const runtime = inspected?.environment ?? locateRuntime(config)
    const { dshAnchor, dshVersion } = runtime
    // The selected installed DSH is the authority for its home/profile semantics.
    const local = inspected ?? profileInstallation(await profileEnvironment(config, runtime), config.profile)
    const { profileDir, declared, installation } = local
    const { dshHome } = local.environment
    if (!declared) throw new Error(`${config.profile} does not declare ${SDK}`)
    if (!installation) throw new Error(`${SDK} is not installed in the selected Profile`)
    const { profileRequire, sdkManifest, sdkVersion } = installation
    if (realpathSync(profileRequire.resolve(SDK + '/package.json')) !== sdkManifest) throw new Error('SDK resolution is outside the selected Profile installation')
    if (!semver.satisfies(sdkVersion, '>=0.6.0')) throw new CliError('CTL_SDK_INCOMPATIBLE', 'Native commands require stable PiTUI 0.6.0 or later in the selected Profile')
    const sdkEntry = realpathSync(profileRequire.resolve(SDK + '/native-client'))
    const path = relative(dirname(sdkManifest), sdkEntry)
    if (path === '..' || path.startsWith('..' + sep) || isAbsolute(path)) throw new Error('Native Client entry is outside its installed package')
    const sdk = await import(pathToFileURL(sdkEntry).href) as DiscoveredSdk
    const apiVersion: unknown = sdk.NATIVE_CLIENT_API_VERSION
    if ((apiVersion !== 1 && apiVersion !== 2) || (mode === 'native' && typeof sdk.attachNativeClient !== 'function')) {
      throw new CliError(
        'CTL_SDK_INCOMPATIBLE',
        'Native commands require Native Client API 1 or 2 and attachNativeClient in the selected Profile',
      )
    }
    return { profile: config.profile, dshHome, profileDir, dshAnchor, dshVersion, sdkEntry, sdkVersion, apiVersion, sdk }
  } catch (error) {
    if (error instanceof CliError) throw error
    throw new CliError('CTL_DISCOVERY_FAILED', messageOf(error))
  }
}
