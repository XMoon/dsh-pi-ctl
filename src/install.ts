import { spawn } from 'node:child_process'
import { statSync } from 'node:fs'
import { join } from 'node:path'
import semver from 'semver'
import { type Config, saveConfig } from './config.js'
import { installedPiTui, launcherNodeVersion, profileEnvironment, SDK } from './discovery.js'
import { officialInvocation } from './delegation.js'
import { chooseLine, selectProfile } from './profiles.js'
import { compatibility, registry } from './compatibility.js'
import { CliError, codeOf, inputError } from './errors.js'
import type { Result } from './output.js'

function present(path: string): boolean {
  try { statSync(path); return true }
  catch (error) { if (codeOf(error) === 'ENOENT') return false; throw error }
}

function allowedInstallArgs(args: string[]): void {
  for (const arg of args) {
    if (arg !== '--save-exact' && arg !== '--no-progress' && !/^--reporter=(default|append-only|ndjson|silent)$/.test(arg)) {
      throw inputError('Smart installation accepts only --save-exact, --no-progress and --reporter=<mode> after --. Use plugin for arbitrary pnpm arguments.')
    }
  }
}

function installed(runtime: Awaited<ReturnType<typeof profileEnvironment>>, dir: string) {
  if (!present(join(dir, 'package.json'))) return { version: null, enabled: false }
  const profile = runtime.readProfileManifest('dsh-pi-ctl', dir)
  const declared = Object.hasOwn(profile.dependencies ?? {}, SDK)
  const enabled = declared && Array.isArray(profile.dsh?.profile?.bundles) && profile.dsh.profile.bundles.includes(SDK)
  const version = present(join(dir, 'node_modules', SDK, 'package.json')) ? installedPiTui(dir).sdkVersion : null
  return { version, enabled }
}

async function runInstaller(invocation: ReturnType<typeof officialInvocation>, signal: AbortSignal): Promise<void> {
  if (signal.aborted) throw inputError('Interrupted before installation.')
  await new Promise<void>((resolve, reject) => {
    const child = spawn(invocation.file, invocation.args, { env: invocation.env, stdio: 'inherit' })
    const abort = () => child.kill('SIGTERM')
    signal.addEventListener('abort', abort, { once: true })
    child.once('error', error => {
      signal.removeEventListener('abort', abort)
      reject(error)
    })
    child.once('close', (code, exitSignal) => {
      signal.removeEventListener('abort', abort)
      if (code === 0 && !signal.aborted) resolve()
      else reject(new CliError('CTL_INSTALL_FAILED', `Official installer exited with ${exitSignal ?? code}; inspect the selected Profile before retrying.`, 1))
    })
    if (signal.aborted) abort()
  })
}

export async function smartInstall(
  config: Config, options: { requested?: string; check: boolean; upgrade: boolean; human: boolean; extra: string[] }, signal: AbortSignal,
): Promise<Result> {
  allowedInstallArgs(options.extra)
  const selected = await selectProfile(config, options.human, signal, false, false, !options.upgrade && !options.check)
  const runtime = await profileEnvironment(selected)
  const profileDir = runtime.resolveProfileDir(selected.profile, runtime.dshHome)
  const current = installed(runtime, profileDir)
  const plan = await compatibility({ ...runtime, nodeVersion: launcherNodeVersion(selected, runtime) }, options.requested, signal)
  const value = {
    profile: selected.profile, dshHome: runtime.dshHome, installed: current.version,
    enabled: current.enabled, ...plan,
    downgrade: plan.target !== null && current.version !== null && semver.gt(current.version, plan.target),
  }
  if (!plan.compatible || plan.target === null) return { kind: 'rejected', code: 'CTL_NO_COMPATIBLE_RELEASE', message: plan.problems.join('; '), value }
  if (options.check) return { kind: 'ok', value }
  if (options.upgrade && current.version === null) throw inputError('PiTUI is not installed in this Profile. Use install.')
  if (value.downgrade && options.requested === undefined) return { kind: 'rejected', code: 'CTL_DOWNGRADE_REQUIRES_VERSION', message: 'Automatic downgrade refused; specify an exact version or channel.', value }
  if (!options.human && plan.historical) return { kind: 'rejected', code: 'CTL_HISTORICAL_REQUIRES_VERSION', message: 'Specify the historical version explicitly or upgrade DSH first.', value }
  if (current.version === plan.target && current.enabled) {
    if (config.profile === undefined && !['cli', 'environment'].includes(config.sources.dsh_home)) {
      saveConfig(config, { ...config.stored, profile: selected.profile, dsh_home: runtime.dshHome })
    }
    return { kind: 'ok', value: { ...value, changed: false } }
  }
  if (options.human) {
    process.stderr.write(JSON.stringify(value, null, 2) + '\n')
    if (plan.upgradeDshRecommended) process.stderr.write(`DSH ${plan.recommendedDsh} is recommended. Upgrade DSH with its existing package manager first, or continue with this compatible release.\n`)
    process.stderr.write('Finish active work before incompatible upgrades. CTL does not restart the Host.\n')
    if (!/^y(es)?$/i.test((await chooseLine(`Install PiTUI ${plan.target}? [y/N] `, signal)).trim())) {
      throw new CliError('CTL_SELECTION_CANCELLED', 'Installation cancelled.', 2)
    }
  }
  const invocation = officialInvocation({ ...selected, dshHome: runtime.dshHome }, [
    'plugin', '--profile', selected.profile, '--', 'add', SDK + '@' + plan.target,
    '--save-exact', '--registry=' + registry, '--config.@xmoon76:registry=' + registry, ...options.extra,
  ])
  await runInstaller(invocation, signal)
  let verified
  try { verified = installed(runtime, profileDir) }
  catch (error) {
    return { kind: 'accepted-unverified', code: 'CTL_INSTALL_READBACK', message: String(error), value }
  }
  if (verified.version !== plan.target || !verified.enabled) {
    return { kind: 'accepted-unverified', code: 'CTL_INSTALL_READBACK', message: 'Installer returned success, but installed version or enabled bundle differs.', value: { ...value, observed: verified } }
  }
  if (config.profile === undefined && !['cli', 'environment'].includes(config.sources.dsh_home)) {
    try { saveConfig(config, { ...config.stored, profile: selected.profile, dsh_home: runtime.dshHome }) }
    catch (error) {
      return { kind: 'published-with-error', code: 'CTL_INSTALL_CONFIG_WRITE', message: String(error), value: { ...value, observed: verified, changed: true } }
    }
  }
  return { kind: 'ok', value: { ...value, installed: verified.version, enabled: true, changed: true } }
}
