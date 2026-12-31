import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { type Config, type SelectedConfig, latestStoredConfig, saveConfig, validProfile } from './config.js'
import { installedPiTui, profileEnvironment, SDK } from './discovery.js'
import { CliError, codeOf, messageOf } from './errors.js'
import { terminalText } from './output.js'

export function interactive(json: boolean): boolean {
  return !json && process.stdin.isTTY === true && process.stdout.isTTY === true && process.stderr.isTTY === true
}

export async function profileInventory(config: Config) {
  const runtime = await profileEnvironment(config)
  let names: string[]
  try {
    names = readdirSync(join(runtime.dshHome, runtime.profilesDir), { withFileTypes: true })
      .filter(entry => entry.isDirectory() || entry.isSymbolicLink())
      .map(entry => entry.name).sort()
  } catch (error) {
    if (codeOf(error) !== 'ENOENT') throw error
    names = []
  }
  const items: { name: string; version?: string; selectable: boolean; reason?: string; nativeExport?: boolean }[] = []
  for (const name of names) {
    if (name === 'node_modules') continue
    let dir: string
    let profile
    try {
      dir = runtime.resolveProfileDir(validProfile(name), runtime.dshHome)
      profile = runtime.readProfileManifest('dsh-pi-ctl', dir)
    } catch (error) {
      const code = codeOf(error)
      items.push({ name, selectable: false, reason: code === undefined ? messageOf(error) : `${code}: ${messageOf(error)}` })
      continue
    }
    const declared = Object.hasOwn(profile.dependencies ?? {}, SDK)
    const bundles = profile.dsh?.profile?.bundles
    const enabled = Array.isArray(bundles) && bundles.includes(SDK)
    if (!declared && !enabled) continue
    try {
      if (!declared || !enabled) throw new Error('PiTUI must be declared and enabled')
      const installed = installedPiTui(dir)
      let nativeExport = false
      try {
        installed.profileRequire.resolve(SDK + '/native-client')
        nativeExport = true
      } catch (error) {
        const code = codeOf(error)
        if (code !== 'ERR_PACKAGE_PATH_NOT_EXPORTED' && code !== 'MODULE_NOT_FOUND') throw error
      }
      items.push({ name, version: installed.sdkVersion, selectable: true, nativeExport })
    } catch (error) {
      const code = codeOf(error)
      items.push({ name, selectable: false, reason: code === undefined ? messageOf(error) : `${code}: ${messageOf(error)}` })
    }
  }
  return { dshHome: runtime.dshHome, items }
}

// A line prompt owns stdin only on a fully interactive invocation.
export async function chooseLine(prompt: string, signal: AbortSignal): Promise<string> {
  if (signal.aborted) throw new CliError('CTL_INTERRUPTED', 'Interrupted before selection.', 2)
  const input = createInterface({ input: process.stdin, output: process.stderr, terminal: true })
  let cancelled = false
  const abort = () => input.close()
  signal.addEventListener('abort', abort, { once: true })
  input.on('SIGINT', () => { cancelled = true; input.close() })
  try {
    process.stderr.write(prompt)
    for await (const line of input) {
      if (!signal.aborted && !cancelled) return line
      break
    }
    throw new CliError('CTL_SELECTION_CANCELLED', 'Selection cancelled.', cancelled ? 130 : 2)
  } finally {
    signal.removeEventListener('abort', abort)
    input.close()
  }
}

export async function selectProfile(config: Config, allowInteractive: boolean, signal: AbortSignal, explicit = false, persist = true, allowNew = false): Promise<SelectedConfig> {
  if (!explicit && config.profile !== undefined) return { ...config, profile: config.profile }
  let inventory
  try { inventory = await profileInventory(config) }
  catch (error) {
    throw new CliError('CTL_PROFILE_REQUIRED', `Specify --profile or configure a Profile; discovery failed: ${messageOf(error)}`, 2)
  }
  const candidates = inventory.items.filter(item => item.selectable)
  const guidance = candidates.length
    ? 'Available Profiles: ' + candidates.map(item => JSON.stringify(item.name)).join(', ')
    : 'No installed PiTUI Profile found. Run dsh-pi-ctl install.'
  if (!allowInteractive || (candidates.length === 0 && !allowNew)) {
    throw new CliError('CTL_PROFILE_REQUIRED', guidance + ' Specify --profile or run config select interactively.', 2)
  }
  const selection = candidates.length === 0 ? {
    name: validProfile((await chooseLine('New Profile name (e.g. pi-tui, Enter to cancel): ', signal)).trim()),
  } : candidates.length === 1 ? candidates[0]! : await (async () => {
    process.stderr.write(`PiTUI Profiles in ${terminalText(inventory.dshHome)}:\n`)
    for (const [i, item] of candidates.entries()) {
      process.stderr.write(`  ${i + 1}. ${terminalText(item.name)} (${terminalText(item.version ?? 'unknown')})${item.nativeExport ? '' : ' — no Native Client export'}\n`)
    }
    const line = await chooseLine('Select Profile (number, or Enter to cancel): ', signal)
    const index = /^[1-9]\d*$/.test(line.trim()) ? Number(line.trim()) - 1 : -1
    const item = candidates[index]
    if (item === undefined) throw new CliError('CTL_SELECTION_CANCELLED', 'No Profile selected.', 2)
    return item
  })()
  if (signal.aborted) throw new CliError('CTL_INTERRUPTED', 'Interrupted before saving Profile.', 2)
  if (!persist) return { ...config, profile: selection.name, dshHome: inventory.dshHome }
  if (explicit || !['cli', 'environment'].includes(config.sources.dsh_home)) {
    const latest = latestStoredConfig(config)
    const stored = explicit && ['cli', 'environment'].includes(config.sources.dsh_home)
      ? { ...latest, profile: selection.name, dsh_home: inventory.dshHome }
      : { ...latest, profile: selection.name }
    saveConfig(config, stored)
    process.stderr.write(`Saved default Profile ${terminalText(selection.name)}.\n`)
  } else {
    process.stderr.write(`Using Profile ${terminalText(selection.name)} for this invocation only.\n`)
  }
  return { ...config, profile: selection.name, dshHome: inventory.dshHome }
}
