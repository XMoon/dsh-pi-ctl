import { accessSync, constants, readFileSync, realpathSync, statSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import type * as NativeSdk from '@xmoon76/dsh-pi-tui/native-client'
import { type Config } from './config.js'
import { CliError, messageOf } from './errors.js'

const DSH = '@deepseek-ai/dsh'
const SDK = '@xmoon76/dsh-pi-tui'
const DSH_VERSION = '0.2.2-rc.5'

interface PackageManifest {
  name?: string
  version?: string
  bin?: Record<string, string>
  dependencies?: Record<string, string>
}

function manifest(path: string): PackageManifest {
  return JSON.parse(readFileSync(path, 'utf8')) as PackageManifest
}

function executable(name: string): string | undefined {
  if (process.env.PATH === undefined) return undefined
  for (const dir of process.env.PATH.split(delimiter)) {
    const candidate = resolve(dir, name)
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

function packageAnchor(entry: string): string {
  const anchor = realpathSync(createRequire(entry).resolve(DSH + '/package.json'))
  const pkg = manifest(anchor)
  if (pkg.name !== DSH || typeof pkg.bin?.dsh !== 'string') throw new Error('Invalid DSH package manifest')
  const bin = realpathSync(join(dirname(anchor), pkg.bin.dsh))
  if (entry === bin) return anchor

  // Generated Aube shims declare their exact relative target in the header.
  // pnpm shims invoke the package bin relative to their own .bin directory.
  // Do not accept a nearby package simply because Node can resolve it.
  if (basename(entry) !== 'dsh' || basename(dirname(entry)) !== '.bin') throw new Error('Unrecognized DSH launcher')
  const script = readFileSync(entry, 'utf8')
  const aube = /^# aube-bin-shim v2 target=([^\r\n]+)$/m.exec(script)?.[1]
  if (aube && realpathSync(resolve(dirname(entry), aube)) === bin) return anchor
  const target = '$basedir/../' + DSH + '/' + pkg.bin.dsh
  if (script.startsWith('#!/bin/sh\n') && script.includes('basedir=') &&
      script.includes('exec ') && script.includes('"' + target + '"') &&
      realpathSync(resolve(dirname(entry), '../', DSH, pkg.bin.dsh)) === bin) return anchor
  throw new Error('Unrecognized DSH launcher; configure dsh_anchor with the installed DSH package.json')
}

function discoverAnchor(config: Config): string {
  if (config.dshAnchor !== undefined) return realpathSync(config.dshAnchor)
  const launcher = executable('dsh')
  if (launcher === undefined) throw new Error('No executable dsh found on PATH; configure dsh_anchor')
  let entry = realpathSync(launcher)
  if (entry !== launcher && basename(entry) === 'mise') {
    entry = realpathSync(execFileSync(entry, ['which', 'dsh'], { encoding: 'utf8', timeout: 15_000 }).trim())
  }
  return packageAnchor(entry)
}

export interface Discovery {
  profile: string
  dshHome: string
  profileDir: string
  dshAnchor: string
  dshVersion: string
  sdkEntry: string
  sdkVersion: string
  apiVersion: number
  sdk: typeof NativeSdk
}

export async function discover(config: Config): Promise<Discovery> {
  try {
    const dshAnchor = discoverAnchor(config)
    const dsh = manifest(dshAnchor)
    if (basename(dshAnchor) !== 'package.json' || dsh.name !== DSH || dsh.version !== DSH_VERSION) {
      throw new Error(`Native Client requires the installed ${DSH} ${DSH_VERSION} package.json`)
    }
    const req = createRequire(dshAnchor)
    const load = (name: string) => import(pathToFileURL(req.resolve(name)).href)
    // The selected installed DSH is the authority for its home/profile semantics.
    const { resolveDshHome } = await load('@deepseek-ai/dsh-home-paths')
    const { resolveProfileDir, readProfileManifest } = await load('@deepseek-ai/dsh-app-boot')
    const dshHome: string = resolveDshHome(config.dshHome)
    const profileDir: string = resolveProfileDir(config.profile, dshHome)
    const profile: PackageManifest = readProfileManifest('dsh-pi-ctl', profileDir)
    if (!Object.hasOwn(profile.dependencies ?? {}, SDK)) throw new Error(`${config.profile} does not declare ${SDK}`)
    const profileRequire = createRequire(join(profileDir, 'package.json'))
    const sdkManifest = realpathSync(profileRequire.resolve(SDK + '/package.json'))
    const installedManifest = realpathSync(join(profileDir, 'node_modules', SDK, 'package.json'))
    if (sdkManifest !== installedManifest) throw new Error('SDK resolution is outside the selected Profile installation')
    const sdkPackage = manifest(sdkManifest)
    if (sdkPackage.name !== SDK || typeof sdkPackage.version !== 'string') throw new Error('Invalid PiTUI package manifest')
    const sdkEntry = realpathSync(profileRequire.resolve(SDK + '/native-client'))
    const path = relative(dirname(sdkManifest), sdkEntry)
    if (path === '..' || path.startsWith('..' + sep) || isAbsolute(path)) throw new Error('Native Client entry is outside its installed package')
    const sdk: typeof NativeSdk = await import(pathToFileURL(sdkEntry).href)
    if (sdk.NATIVE_CLIENT_API_VERSION !== 1 || typeof sdk.attachNativeClient !== 'function') throw new Error('Unsupported Native Client API; install a qualified SDK in the selected Profile')
    return { profile: config.profile, dshHome, profileDir, dshAnchor, dshVersion: dsh.version, sdkEntry, sdkVersion: sdkPackage.version, apiVersion: sdk.NATIVE_CLIENT_API_VERSION, sdk }
  } catch (error) {
    throw new CliError('CTL_DISCOVERY_FAILED', messageOf(error))
  }
}
