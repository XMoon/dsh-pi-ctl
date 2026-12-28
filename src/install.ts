import { spawn } from 'node:child_process'
import semver from 'semver'
import { type Config, latestStoredConfig, saveConfig } from './config.js'
import { launcherNodeVersion, profileEnvironment, profileInstallation, SDK } from './discovery.js'
import { officialInvocation } from './delegation.js'
import { chooseLine, selectProfile } from './profiles.js'
import { compatibility, compatibilitySources } from './compatibility.js'
import { CliError, inputError } from './errors.js'
import { formatResult, terminalText, type Result } from './output.js'

function allowedInstallArgs(args: string[]): void {
  for (const arg of args) {
    if (arg !== '--save-exact' && arg !== '--no-progress' && !/^--reporter=(default|append-only|ndjson|silent)$/.test(arg)) {
      throw inputError('Smart installation accepts only --save-exact, --no-progress and --reporter=<mode> after --. Use plugin for arbitrary pnpm arguments.')
    }
  }
}

function installed(runtime: Awaited<ReturnType<typeof profileEnvironment>>, profile: string) {
  const local = profileInstallation(runtime, profile)
  return { version: local.installation?.sdkVersion ?? null, enabled: local.enabled }
}

async function runInstaller(invocation: ReturnType<typeof officialInvocation>, signal: AbortSignal): Promise<void> {
  if (signal.aborted) throw inputError('Interrupted before installation.')
  await new Promise<void>((resolve, reject) => {
    const child = spawn(invocation.file, invocation.args, { env: invocation.env, stdio: 'inherit' })
    const abort = () => child.kill('SIGTERM')
    // Windows Ctrl+C reaches the console child directly. child.kill there
    // forcibly terminates it instead of allowing the official installer to settle.
    if (process.platform !== 'win32') signal.addEventListener('abort', abort, { once: true })
    child.once('error', error => {
      signal.removeEventListener('abort', abort)
      reject(error)
    })
    child.once('close', (code, exitSignal) => {
      signal.removeEventListener('abort', abort)
      if (code === 0 && !signal.aborted) resolve()
      else reject(new CliError('CTL_INSTALL_FAILED', `Official installer exited with ${exitSignal ?? code}; inspect the selected Profile before retrying.`, 1))
    })
    if (signal.aborted && process.platform !== 'win32') abort()
  })
}

export async function smartInstall(
  config: Config, options: {
    requested?: string; check: boolean; upgrade: boolean; human: boolean; extra: string[]
    registry?: string; compatMatrixRoot?: string; yes?: boolean; force?: boolean
  }, signal: AbortSignal,
): Promise<Result> {
  allowedInstallArgs(options.extra)
  if (options.force && options.check) throw inputError('--force cannot be used with --check.')
  const selected = await selectProfile(config, options.human, signal, false, false, !options.upgrade && !options.check)
  const runtime = await profileEnvironment(selected)
  const current = installed(runtime, selected.profile)
  const sources = compatibilitySources({ registry: options.registry, compatMatrixRoot: options.compatMatrixRoot })
  const plan = await compatibility({ ...runtime, nodeVersion: launcherNodeVersion(selected, runtime) }, options.requested, signal, sources, Boolean(options.force))
  const downgrade = plan.target !== null && current.version !== null && semver.gt(current.version, plan.target)
  const forcedIncompatible = Boolean(options.force && !plan.compatible && plan.target !== null)
  const rollbackCommand = (forcedIncompatible || plan.untestedDsh) && plan.target !== null && current.version !== null && current.version !== plan.target
    ? `dsh-pi-ctl upgrade ${current.version}`
    : undefined
  const rollbackNote = rollbackCommand === undefined ? [] : [
    `To roll back later, run: ${rollbackCommand} (rollback is not guaranteed to be issue-free; upgrading may change data formats).`,
  ]
  const guidance = [
    ...(forcedIncompatible ? [
      `WARNING: --force bypasses compatibility checks (${plan.problems.join('; ')}). Installing PiTUI ${plan.target} on DSH ${runtime.dshVersion} may break the Host or Profile data.`,
      ...rollbackNote,
    ] : []),
    ...(plan.untestedDsh ? [
      `DSH ${runtime.dshVersion} is within the compatibility window but not in the tested list; compatibility is not guaranteed.`,
      ...rollbackNote,
    ] : []),
    ...(downgrade ? [`Downgrade from PiTUI ${current.version} to ${plan.target}: older builds may not support existing Profile data or Host protocol. Back up before proceeding.`] : []),
    ...(plan.upgradeDshRecommended ? [`DSH ${plan.recommendedDsh} is recommended. Upgrade DSH with its original installation manager (mise, npm, pnpm or source); CTL does not upgrade DSH.`] : []),
    'Before changing DSH runtime or Host protocol, or first updating a Host that predates the root-owned runtime, finish active work, back up the Profile and data, explicitly stop the old Host, update, then start it with the supported pairing.',
    'For a root-owned Host with the same DSH runtime and compatible wire protocol, the package update can leave the Host running; explicitly run daemon restart to adopt the installed build. CTL never automatically stops, starts or restarts the Host during installation.',
  ]
  const value = {
    profile: selected.profile, dshHome: runtime.dshHome, installed: current.version,
    enabled: current.enabled, ...plan,
    downgrade,
    ...(rollbackCommand === undefined ? {} : { rollbackCommand }),
    guidance,
  }
  if (!options.force && (!plan.compatible || plan.target === null)) return { kind: 'rejected', code: 'CTL_NO_COMPATIBLE_RELEASE', message: plan.problems.join('; '), value }
  if (plan.target === null) return { kind: 'rejected', code: 'CTL_NO_COMPATIBLE_RELEASE', message: plan.problems.join('; '), value }
  if (options.check) return { kind: 'ok', value }
  if (options.upgrade && current.version === null) throw inputError('PiTUI is not installed in this Profile. Use install.')
  if (value.downgrade && options.requested === undefined) return { kind: 'rejected', code: 'CTL_DOWNGRADE_REQUIRES_VERSION', message: 'Automatic downgrade refused; specify an exact version or channel.', value }
  if (!options.human && !options.force && plan.historical) return { kind: 'rejected', code: 'CTL_HISTORICAL_REQUIRES_VERSION', message: 'Specify the historical version explicitly or upgrade DSH first.', value }
  if (current.version === plan.target && current.enabled) {
    if (config.profile === undefined && !['cli', 'environment'].includes(config.sources.dsh_home)) {
      saveConfig(config, { ...latestStoredConfig(config), profile: selected.profile })
    }
    return { kind: 'ok', value: { ...value, changed: false } }
  }
  if (plan.untestedDsh && !options.human && !options.yes && !options.force) {
    return {
      kind: 'rejected', code: 'CTL_UNTESTED_CONFIRMATION_REQUIRED',
      message: `DSH ${runtime.dshVersion} is not in the tested list; re-run with --yes to confirm installation of PiTUI ${plan.target}.`,
      value,
    }
  }
  if (options.human && !options.yes) {
    process.stderr.write(formatResult({ kind: 'ok', value }, false))
    const prompt = forcedIncompatible
      ? `Force install PiTUI ${plan.target} despite incompatibility? [y/N] `
      : plan.untestedDsh
        ? `DSH ${runtime.dshVersion} is untested. Install PiTUI ${plan.target}? [y/N] `
        : `Install PiTUI ${plan.target}? [y/N] `
    if (!/^y(es)?$/i.test((await chooseLine(prompt, signal)).trim())) {
      throw new CliError('CTL_SELECTION_CANCELLED', 'Installation cancelled.', 2)
    }
  } else {
    for (const advice of guidance) process.stderr.write(terminalText(advice) + '\n')
  }
  const invocation = officialInvocation({ ...selected, dshHome: runtime.dshHome }, [
    'plugin', '--profile', selected.profile, '--', 'add', SDK + '@' + plan.target,
    '--save-exact', '--registry=' + sources.registry, '--config.@xmoon76:registry=' + sources.registry, ...options.extra,
  ], runtime)
  await runInstaller(invocation, signal)
  let verified
  try { verified = installed(runtime, selected.profile) }
  catch (error) {
    return { kind: 'accepted-unverified', code: 'CTL_INSTALL_READBACK', message: String(error), value }
  }
  if (verified.version !== plan.target || !verified.enabled) {
    return { kind: 'accepted-unverified', code: 'CTL_INSTALL_READBACK', message: 'Installer returned success, but installed version or enabled bundle differs.', value: { ...value, observed: verified } }
  }
  if (config.profile === undefined && !['cli', 'environment'].includes(config.sources.dsh_home)) {
    try { saveConfig(config, { ...latestStoredConfig(config), profile: selected.profile }) }
    catch (error) {
      return { kind: 'published-with-error', code: 'CTL_INSTALL_CONFIG_WRITE', message: String(error), value: { ...value, observed: verified, changed: true } }
    }
  }
  return { kind: 'ok', value: { ...value, installed: verified.version, enabled: true, changed: true } }
}
