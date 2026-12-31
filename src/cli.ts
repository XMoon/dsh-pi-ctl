#!/usr/bin/env node
import { Argument, Command, CommanderError, Option } from 'commander'
import { readFileSync } from 'node:fs'
import { isAbsolute, posix, win32 } from 'node:path'
import { addAbortSignal } from 'node:stream'
import { text as streamText } from 'node:stream/consumers'
import type { NativeSession, NativeHistoryOptions, NativeSessionConfiguration, NativePromptPart, NativeSubagentModelSettings, NativeSubagentAllowedModelRoute, NativeCancellableReadResult, NativeSessionSummary, NativeNotDispatchedFailure, NativeSubagentSnapshot, NativePromptResult, NativeOpenSessionOptions, NativeWorkspaceRoster, NativeScheduleTargetRequest, NativeWorkspaceEnvironmentResource, NativeSessionSearchArchived, NativeSessionSearchOptions } from '@xmoon76/dsh-pi-tui/native-client'
import { applyConfigSet, applyConfigUnset, configPath, configValue, configView, loadConfig, resolveCredentialTarget, resolveHostTarget, saveConfig, type Config, type GlobalOptions, type HostTarget } from './config.js'
import { interactive, profileInventory, selectProfile } from './profiles.js'
import { delegationRoute, delegationArguments, delegate } from './delegation.js'
import { completionCandidates, completionScripts, completionShells, type CompletionShell } from './completion.js'
import { smartInstall } from './install.js'
import { discover, locateRuntime, profileEnvironment, profileInstallation, requireRemoteLogin, requireRemoteLogout, type Discovery, type Runtime } from './discovery.js'
import { prepareFastTuiLaunch } from './fast-launch.js'
import { withClient, withCredentialHome, withSession, type AttachOptions, type NativeRoot, type NativeRootStatus } from './client.js'
import { errorExit, errorResult, exitFor, formatResult, isWriteReceipt, type Result } from './output.js'
import { compactReadResult, compactWaitResult, omitWaitOutput } from './compact.js'
import { CliError, inputError, codeOf, messageOf } from './errors.js'
import { followSession } from './follow.js'
import { interaction } from './interaction.js'
import { approvalDecision, interactionRef, questionAnswer } from './live-interaction.js'
import { readContributionOptions, type ContributionFiles } from './contributions.js'
import { observeJob, observeSnapshots } from './observations.js'
import { collectAttachment, imageRef, jsonInput, readAttachments } from './attachments.js'
import { manageSkills, showSkill, type SkillOptions } from './skills.js'
import { readDeliverables } from './deliverables.js'
import { scheduleExpectedUpdatedAt, scheduleHistoryLimit, schedulePatch, scheduleTarget, scheduleTiming } from './schedule.js'

const version = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version as string
const program = new Command()
const controller = new AbortController()
let interrupted: number | undefined
let outputFailure: Error | undefined
let cleanupFailed = false
let streaming = false
let rawDelegation: 'acp-stdio' | 'other' | undefined
let resultExit = 0
let finalResult: Result | undefined
let interactionReceipt: NativePromptResult | undefined
let scopedInteraction = false

function interrupt(code: number): void {
  interrupted ??= code
  controller.abort()
}

function emitFrame(frame: object): void {
  if (!outputFailure) process.stdout.write(JSON.stringify(frame) + '\n')
}
function hostPath(value: string): string {
  if (!isAbsolute(value) || value.includes('\0')) throw inputError('Expected an absolute Host path')
  return value
}
type HostPathClass = 'workspace' | 'schedule'
interface HostPathInput { readonly value: string; readonly class: HostPathClass }
function remoteHostPlatform(status: NativeRootStatus): 'linux' | 'darwin' | 'win32' {
  if ('hostPlatform' in status.identity) return status.identity.hostPlatform
  throw new CliError('CTL_FAILED', 'The selected Host identity did not include hostPlatform.')
}
function validateRemoteHostPath(platform: 'linux' | 'darwin' | 'win32', input: HostPathInput): void {
  if (platform === 'win32') {
    if (input.class === 'workspace') {
      const root = win32.parse(input.value).root
      if (!win32.isAbsolute(input.value) || root === '\\' || root === '/') throw inputError('Expected an absolute Host path')
    } else if (!win32.isAbsolute(input.value)) throw inputError('Expected an absolute Host path')
  } else if (!posix.isAbsolute(input.value)) throw inputError('Expected an absolute Host path')
}
const onInterrupt = () => interrupt(130)
const onTerminate = () => interrupt(143)
const onOutputError = (error: Error) => { outputFailure = error; controller.abort() }

function cleanupFailure(error: unknown): void {
  cleanupFailed = true
  process.stderr.write('Client cleanup failed: ' + JSON.stringify(scopedInteraction ? { ...errorResult(error), message: 'Scoped interaction cleanup failed.' } : errorResult(error)) + '\n')
}

function output(result: Result): void {
  finalResult = result
  resultExit = exitFor(result)
  if (!outputFailure) {
    if (rawDelegation === 'acp-stdio' || (rawDelegation && !program.opts<GlobalOptions>().json)) process.stderr.write(formatResult(result, false))
    else if (streaming) process.stdout.write(JSON.stringify({ type: result.kind === 'ok' ? 'end' : 'error', result }) + '\n')
    else process.stdout.write(formatResult(result, Boolean(program.opts<GlobalOptions>().json) || !process.stdout.isTTY))
  }
}

type Action = (client: NativeRoot, status: NativeRootStatus, discovery: Discovery) => Promise<Result>
async function executeCommand(action: Action, canSelect: boolean, lifetime: AbortSignal,
  attachOptions?: AttachOptions, pathInput?: HostPathInput | readonly HostPathInput[]): Promise<Result> {
  const options = program.opts<GlobalOptions>()
  const loaded = loadConfig(options)
  const target = resolveHostTarget(loaded)
  const pathInputs = pathInput === undefined ? [] : Array.isArray(pathInput) ? pathInput : [pathInput]
  if (target.kind === 'local') for (const entry of pathInputs) hostPath(entry.value)
  const config = await selectProfile(loaded, canSelect && !streaming && interactive(Boolean(options.json)), lifetime)
  lifetime.throwIfAborted()
  const found = await discover(config)
  lifetime.throwIfAborted()
  return withClient(found, target, lifetime, async (client, status) => {
    if (pathInputs.length > 0 && target.kind === 'remote') {
      const platform = remoteHostPlatform(status)
      for (const entry of pathInputs) validateRemoteHostPath(platform, entry)
    }
    return action(client, status, found)
  }, cleanupFailure, attachOptions)
}
async function runCommand(action: Action, canSelect = true, attachOptions?: AttachOptions, pathInput?: HostPathInput | readonly HostPathInput[]): Promise<void> {
  output(await executeCommand(action, canSelect, controller.signal, attachOptions, pathInput))
}

const scheduleMethods = [
  'readScheduleDeliveryLimits', 'scheduleCatalog', 'listSchedules', 'readSchedule',
  'readScheduleHistory', 'createSchedule', 'editSchedule', 'runSchedule',
] as const

async function localDoctor(): Promise<void> {
  const config = loadConfig(program.opts<GlobalOptions>())
  const nativeCapabilities: {
    baseline: 'admitted' | 'incompatible' | 'not-verified'
    remoteAttach: 'sdk-present' | 'sdk-missing' | 'not-verified'
    features: {
      'session.search.content': 'sdk-present' | 'sdk-missing' | 'not-verified'
      'session.fork': 'sdk-present' | 'sdk-missing' | 'not-verified'
      'file.list': 'sdk-present' | 'sdk-missing' | 'not-verified'
      'mcp.manager': 'sdk-present' | 'sdk-missing' | 'not-verified'
      schedule: 'sdk-present' | 'sdk-missing' | 'not-verified'
      'workspace.environment': 'sdk-present' | 'sdk-missing' | 'not-verified'
    }
  } = { baseline: 'not-verified', remoteAttach: 'not-verified', features: {
    'session.search.content': 'not-verified', 'session.fork': 'not-verified', 'file.list': 'not-verified', 'mcp.manager': 'not-verified', schedule: 'not-verified', 'workspace.environment': 'not-verified',
  } }
  const facts: Record<string, unknown> = {
    configPath: config.configPath, profile: config.profile ?? null, nodeVersion: process.versions.node, nativeCapabilities,
  }
  let target: HostTarget | undefined
  try {
    target = resolveHostTarget(config)
    facts.hostTarget = target
    const runtime = locateRuntime(config)
    Object.assign(facts, { dshAnchor: runtime.dshAnchor, dshVersion: runtime.dshVersion })
    const environment = await profileEnvironment(config, runtime)
    facts.dshHome = environment.dshHome
    if (!config.profile) {
      facts.profiles = (await profileInventory(config)).items
      throw new CliError('CTL_PROFILE_REQUIRED', 'Choose a Profile with config select, or specify --profile. Use install if PiTUI is not installed.', 2)
    }
    const selected = { ...config, profile: config.profile }
    const local = profileInstallation(environment, config.profile)
    Object.assign(facts, {
      profileDir: local.profileDir, sdkVersion: local.installation?.sdkVersion ?? null,
      tui: { installed: local.installation !== undefined, declared: local.declared, enabled: local.enabled, compatibility: 'not-checked' },
    })
    const found = await discover(selected, local)
    Object.assign(facts, { sdkEntry: found.sdkEntry, apiVersion: found.apiVersion })
    nativeCapabilities.remoteAttach = found.apiVersion === 2 && typeof found.sdk.attachRemoteNativeClient === 'function' ? 'sdk-present' : 'sdk-missing'
    const status = await withClient(found, target, controller.signal, async (client, status) => {
      nativeCapabilities.baseline = 'admitted'
      nativeCapabilities.features['session.search.content'] = typeof client.searchSessions === 'function' ? 'sdk-present' : 'sdk-missing'
      nativeCapabilities.features['session.fork'] = typeof client.forkSession === 'function' ? 'sdk-present' : 'sdk-missing'
      nativeCapabilities.features['file.list'] = typeof client.listFiles === 'function' ? 'sdk-present' : 'sdk-missing'
      nativeCapabilities.features['mcp.manager'] = typeof client.listMcpServers === 'function'
        && typeof client.probeMcpServer === 'function'
        && typeof client.restartMcpServer === 'function' ? 'sdk-present' : 'sdk-missing'
      nativeCapabilities.features.schedule = scheduleMethods.every(method => typeof client[method] === 'function') ? 'sdk-present' : 'sdk-missing'
      nativeCapabilities.features['workspace.environment'] = found.apiVersion >= 2
        && typeof client.updateWorkspaceEnvironment === 'function'
        && typeof client.checkWorkspaceEnvironmentResources === 'function' ? 'sdk-present' : 'sdk-missing'
      return status
    }, cleanupFailure)
    output({ kind: 'ok', value: { ...facts, host: status } })
    resultExit = exitFor({ kind: 'ok', value: status })
  } catch (error) {
    if (target === undefined) {
      output({ ...errorResult(error), value: facts })
      resultExit = errorExit(error)
      return
    }
    const result = !config.profile && !facts.profiles ? new CliError('CTL_PROFILE_REQUIRED', 'Specify --profile or configure a default Profile. ' + messageOf(error), 2) :
      error instanceof CliError || facts.apiVersion !== undefined || codeOf(error)?.startsWith('NATIVE_') ? error :
      new CliError('CTL_DISCOVERY_FAILED', messageOf(error))
    if (codeOf(result) === 'CTL_SDK_INCOMPATIBLE') nativeCapabilities.baseline = 'incompatible'
    if (!facts.dshAnchor) facts.guidance = 'Install or repair DSH using its original package manager; check PATH or config dsh_anchor.'
    else if (target?.kind === 'local' && codeOf(result) === 'NATIVE_CLIENT_HOST_UNAVAILABLE') facts.guidance = 'If a daemon is needed, start it explicitly with daemon start.'
    else if (target?.kind === 'remote' && ['REMOTE_CREDENTIAL_MISSING', 'REMOTE_CREDENTIAL_EXPIRED'].includes(codeOf(result) ?? '')) {
      facts.guidance = 'Run dsh-pi-ctl remote login <key|base-url> to authenticate this Remote Host.'
    }
    else if (['CTL_SDK_INCOMPATIBLE', 'CTL_DISCOVERY_FAILED', 'NATIVE_CLIENT_UNSUPPORTED_DSH', 'HOST_PROTOCOL_INCOMPATIBLE'].includes(codeOf(result) ?? '')) {
      facts.guidance = 'Inspect config profiles and upgrade --check. TUI launch and official management do not require Native Client compatibility.'
    }
    output({ ...errorResult(result), value: facts })
    resultExit = errorExit(result)
  }
}

program
  .name('dsh-pi-ctl')
  .description('Launch and manage DeepSeek Harness PiTUI, with agent automation.\n\nFor AI agents:\n  Install or update the bundled skill before using this CLI.\n  dsh-pi-ctl skills install --agent universal\n  dsh-pi-ctl skills update\n  Read without installing: dsh-pi-ctl skills show\n  List bundled skill files: dsh-pi-ctl skills show --files')
  .version(version)
  .option('--profile <name>', 'DSH Profile to use')
  .option('--host <key|base-url>', 'Global prefix: select a configured Host key, HTTP(S) URL, or local')
  .option('--dsh-home <path>', 'DSH home override')
  .option('--config <path>', 'TOML configuration file')
  .option('--no-fast', 'Use full official startup without the managed fast overlay')
  .option('--json', 'Emit machine-readable JSON')
  .exitOverride()
  .configureOutput({ outputError: () => {} })

program.hook('preAction', (_thisCommand, actionCommand) => {
  if (program.opts<GlobalOptions>().host === undefined) return
  let top = actionCommand
  while (top.parent !== null && top.parent !== program) top = top.parent
  const onlineDoctor = top.name() === 'doctor' && actionCommand.opts<{ online?: boolean }>().online === true
  if (['config', 'completion', '__complete', 'skills', 'install', 'upgrade'].includes(top.name()) || onlineDoctor || top.name() === 'remote') {
    throw inputError('--host is not valid with this command; specify Host selection only for Host-bearing commands.')
  }
})

program.commandsGroup('Launch:')
program.command('tui [args...]').description('Launch PiTUI and forward official arguments')
  .action(() => { throw inputError('Place CTL global options before the official command.') })
program.addHelpText('after', '\nExamples:\n  dsh-pi-ctl                  Open PiTUI in an interactive terminal\n  dsh-pi-ctl -c               Continue a Session\n  dsh-pi-ctl --session        Browse Sessions\n  dsh-pi-ctl config select    Choose a default Profile\n  dsh-pi-ctl upgrade --check  Check compatible releases\n')
program.commandsGroup('Management:')
for (const [entry, description] of [
  ['daemon', 'Delegate official daemon management'],
  ['web', 'Delegate official Web frontend management'],
  ['acp', 'Delegate official ACP listener or stdio'],
  ['plugin', 'Delegate official Profile plugin management'],
]) {
  program.command(`${entry} [args...]`).description(description!)
    .action(() => { throw inputError('Place CTL global options before the official command.') })
}

program.command('completion').description('Generate local shell completion setup')
  .addArgument(new Argument('<shell>').choices([...completionShells]))
  .action((shell: CompletionShell) => {
    if (program.opts<GlobalOptions>().json) throw inputError('Shell completion emits source code; omit --json.')
    process.stdout.write(completionScripts[shell])
  })
program.command('__complete', { hidden: true })
  .addArgument(new Argument('<shell>').choices([...completionShells]))
  .argument('<prefix>')
  .argument('[words...]')
  .action((shell: CompletionShell, prefix: string, words: string[]) => {
    const candidates = completionCandidates(program, shell, prefix, words)
    if (candidates.length) process.stdout.write(candidates.join('\n') + '\n')
  })

const skills = program.command('skills').description('Manage the local bundled Agent Skill (offline, independent of DSH)')
  .option('--agent <type>', 'Repeatable: universal (DSH, Codex, OpenCode, ...) or claude-code', (value: string, previous: string[]) => [...previous, value], [])
  .option('--scope <scope>', 'Installation scope: user (default) or project')
  .option('--dir <skills-root>', 'Custom skills root instead of --agent/--scope')
skills.action(async (options: SkillOptions) => output(await manageSkills('status', options, version, false, controller.signal)))
skills.command('show [relative-file]')
  .description('Read a bundled skill file (default SKILL.md) as UTF-8 text (even in pipes); use global --json for a JSON result')
  .option('--files', 'List all bundled relative file paths instead of reading a file')
  .action((path: string | undefined, options: { files?: boolean }) => {
    const json = Boolean(program.opts<GlobalOptions>().json)
    try {
      const targets = skills.opts<SkillOptions>()
      if (targets.agent?.length || targets.scope !== undefined || targets.dir !== undefined) throw inputError('skills show does not accept installation targets.')
      const result = showSkill(path, Boolean(options.files), json)
      if (typeof result === 'string') process.stdout.write(result)
      else output(result)
    } catch (error) {
      if (json || options.files) throw error
      process.stderr.write(formatResult(errorResult(error), false))
      resultExit = errorExit(error)
    }
  })
for (const [operation, description] of [
  ['install', 'Install the complete bundled skill; choose targets explicitly outside a TTY'],
  ['update', 'Sync managed installations to this CLI version, without network access'],
  ['uninstall', 'Remove only unmodified managed installations'],
] as const) {
  skills.command(operation).description(description).configureHelp({ showGlobalOptions: true })
    .action(async () => {
      output(await manageSkills(operation, skills.opts<SkillOptions>(), version, interactive(Boolean(program.opts<GlobalOptions>().json)), controller.signal))
    })
}

const settings = program.command('config').description('Inspect or manage CLI configuration')
function saveConfigEdit(config: Config, stored: Config['stored']): void {
  saveConfig(config, stored)
  if (config.stored.profile !== undefined && config.stored.dsh_home !== stored.dsh_home) {
    process.stderr.write('The saved Profile may not be valid in the new DSH home. Check config profiles or run config select.\n')
  }
}
settings.action(() => {
  const config = loadConfig(program.opts<GlobalOptions>())
  output({ kind: 'ok', value: { path: config.configPath, ...configView(config) } })
})
settings.command('path').description('Show the CLI configuration file path')
  .action(() => output({ kind: 'ok', value: configPath(program.opts<GlobalOptions>()) }))
settings.command('get <key>').description('Read the effective value and source')
  .action((key: string) => {
    const config = loadConfig(program.opts<GlobalOptions>())
    output({ kind: 'ok', value: configValue(config, key) })
  })
settings.command('set <key> <value>').description('Set a persistent CLI configuration value')
  .action((key: string, value: string) => {
    const config = loadConfig(program.opts<GlobalOptions>(), process.env, true)
    const edit = applyConfigSet(config, key, value)
    saveConfigEdit(config, edit.stored)
    output({ kind: 'ok', value: { key: edit.key, stored: edit.storedValue, path: config.configPath } })
  })
settings.command('unset <key>').description('Remove a persistent CLI configuration value')
  .action((key: string) => {
    const config = loadConfig(program.opts<GlobalOptions>())
    const edit = applyConfigUnset(config, key)
    if (edit.changed) saveConfigEdit(config, edit.stored)
    output({ kind: 'ok', value: { key: edit.key, path: config.configPath } })
  })
settings.command('profiles').description('Discover PiTUI Profiles without starting a Host')
  .action(async () => output({ kind: 'ok', value: await profileInventory(loadConfig(program.opts<GlobalOptions>())) }))
settings.command('select').description('Choose and save a default PiTUI Profile')
  .action(async () => {
    const options = program.opts<GlobalOptions>()
    const config = await selectProfile(loadConfig(options, process.env, true), interactive(Boolean(options.json)), controller.signal, true)
    output({ kind: 'ok', value: { profile: config.profile, dshHome: config.dshHome, path: config.configPath } })
  })

for (const entry of ['install', 'upgrade'] as const) {
  program.command(entry + ' [version] [args...]').description(entry === 'install' ? 'Install a compatible PiTUI release' : 'Upgrade PiTUI to a compatible release')
    .option('--check', 'Only check compatibility; do not install')
    .option('--yes', 'Skip confirmation prompts (also confirms untested DSH releases)')
    .option('--force', 'DANGEROUS: Force installation outside the compatibility window (may break Host or Profile data)')
    .option('--registry <url>', 'Override the npm registry base URL')
    .option('--compat-matrix-root <url>', 'Override the compatibility matrix base URL')
    .action(async (requested: string | undefined, extra: string[], opts: { check?: boolean; yes?: boolean; force?: boolean; registry?: string; compatMatrixRoot?: string }) => {
      // Commander places the first token after -- in the optional version
      // positional when no version was supplied.
      if (requested?.startsWith('--') && process.argv.includes('--')) {
        extra = [requested, ...extra]
        requested = undefined
      }
      if (opts.force && opts.check) throw inputError('--force cannot be used with --check.')
      const options = program.opts<GlobalOptions>()
      if (options.json && !opts.check) throw inputError('Use --json with --check; the official installer owns its output.')
      output(await smartInstall(loadConfig(options, process.env, !opts.check), {
        requested, extra, check: Boolean(opts.check), upgrade: entry === 'upgrade', human: interactive(Boolean(options.json)),
        registry: opts.registry, compatMatrixRoot: opts.compatMatrixRoot, yes: Boolean(opts.yes), force: Boolean(opts.force),
      }, controller.signal))
    })
}
program.command('doctor').description('Check configuration, installed SDK and running Host')
  .option('--online', 'Check published PiTUI compatibility without modifying the Profile')
  .option('--registry <url>', 'Override the npm registry base URL for --online')
  .option('--compat-matrix-root <url>', 'Override the compatibility matrix base URL for --online')
  .action(async (opts: { online?: boolean; registry?: string; compatMatrixRoot?: string }) => {
    if (!opts.online && (opts.registry !== undefined || opts.compatMatrixRoot !== undefined)) {
      throw inputError('--registry and --compat-matrix-root require --online.')
    }
    if (opts.online) {
      const options = program.opts<GlobalOptions>()
      output(await smartInstall(loadConfig(options), {
        check: true, upgrade: true, human: interactive(Boolean(options.json)), extra: [],
        registry: opts.registry, compatMatrixRoot: opts.compatMatrixRoot,
      }, controller.signal))
    } else await localDoctor()
  })
const remote = program.command('remote').description('Manage cached Remote Host credentials')
remote.command('login <key|base-url>')
  .description('Sign in to a Remote Host and persist its credential in the selected Profile DSH home')
  .option('--relogin', 'Ignore a cached credential and sign in interactively again')
  .action(async (selector: string, opts: { relogin?: boolean }) => {
    const options = program.opts<GlobalOptions>()
    if (options.json) throw inputError('remote login uses interactive hidden credential input; omit --json.')
    const loaded = loadConfig(options)
    const target = resolveCredentialTarget(loaded, selector)
    const config = await selectProfile(loaded, interactive(false), controller.signal)
    controller.signal.throwIfAborted()
    const found = await discover(config, undefined, 'login')
    requireRemoteLogin(found)
    controller.signal.throwIfAborted()
    const result = await withCredentialHome(found, controller.signal, () => found.sdk.loginNativeRemote!({
      dshAnchor: found.dshAnchor,
      profile: found.profile,
      baseUrl: target.baseUrl,
      signal: controller.signal,
      ...(opts.relogin === true ? { relogin: true } : {}),
    }))
    output(result.kind === 'persisted' ? { kind: 'committed', value: result } : { kind: 'ok', value: result })
  })
remote.command('logout <key|base-url>')
  .description('Remove one cached Remote Host credential without contacting the Host')
  .action(async (selector: string) => {
    const options = program.opts<GlobalOptions>()
    const loaded = loadConfig(options)
    const target = resolveCredentialTarget(loaded, selector)
    const config = await selectProfile(loaded, interactive(Boolean(options.json)), controller.signal)
    controller.signal.throwIfAborted()
    const found = await discover(config, undefined, 'logout')
    requireRemoteLogout(found)
    controller.signal.throwIfAborted()
    const result = await withCredentialHome(found, controller.signal, () => found.sdk.logoutNativeRemote!({
      dshAnchor: found.dshAnchor,
      profile: found.profile,
      baseUrl: target.baseUrl,
      signal: controller.signal,
    }))
    output(result === 'removed' ? { kind: 'committed', value: result } : { kind: 'ok', value: result })
  })
program.commandsGroup('Session & automation:')
const host = program.command('host').description('Inspect the existing Host')
host.command('status').description('Read authenticated Host status')
  .action(async () => runCommand(async (_client, status) => ({ kind: 'ok', value: status })))
const mcp = program.command('mcp').description('Inspect, probe, or restart Host MCP manager servers')
mcp.command('list').description('Read the complete Host MCP manager roster')
  .action(async () => {
    await runCommand(async client => {
      if (typeof client.listMcpServers !== 'function') return unsupportedCapability('listMcpServers')
      return client.listMcpServers({ signal })
    })
  })
mcp.command('probe <name>').description('Run one independent Host probe for an MCP server name')
  .action(async (name: string) => {
    nonempty(name, 'MCP server name')
    await runCommand(async client => {
      if (typeof client.probeMcpServer !== 'function') return unsupportedCapability('probeMcpServer')
      return client.probeMcpServer(name, { signal })
    })
  })
mcp.command('restart <name>').description('Request one Host MCP manager remount (admission only)')
  .action(async (name: string) => {
    nonempty(name, 'MCP server name')
    await runCommand(async client => {
      if (typeof client.restartMcpServer !== 'function') return unsupportedCapability('restartMcpServer')
      return client.restartMcpServer(name, { signal })
    })
  })

const schedule = program.command('schedule').description('Read or manage official Host Schedules')
const usesScheduleWorkspaceId = (target: NativeScheduleTargetRequest | undefined): boolean => target !== undefined && target.kind !== 'session' && target.create?.workspaceId !== undefined
schedule.command('limits').description('Read official Schedule delivery limits')
  .action(async () => runCommand(async client => {
    if (typeof client.readScheduleDeliveryLimits !== 'function') return unsupportedCapability('readScheduleDeliveryLimits')
    return client.readScheduleDeliveryLimits({ signal })
  }))
schedule.command('catalog').description('Read the complete Schedule catalog')
  .action(async () => runCommand(async client => {
    if (typeof client.scheduleCatalog !== 'function') return unsupportedCapability('scheduleCatalog')
    return client.scheduleCatalog({ signal })
  }))
schedule.command('list').description('List Schedules with an optional active filter and paging')
  .addOption(new Option('--active', 'Filter to active Schedules').conflicts('inactive'))
  .addOption(new Option('--inactive', 'Filter to inactive Schedules').conflicts('active'))
  .option('--limit <n>', 'Maximum entries', integer(1))
  .option('--offset <n>', 'Entry offset', integer(0))
  .action(async (opts: { active?: boolean; inactive?: boolean; limit?: number; offset?: number }) => {
    await runCommand(async client => {
      if (typeof client.listSchedules !== 'function') return unsupportedCapability('listSchedules')
      return client.listSchedules({
        ...(opts.active ? { active: true } : opts.inactive ? { active: false } : {}),
        ...(opts.limit === undefined ? {} : { limit: opts.limit }),
        ...(opts.offset === undefined ? {} : { offset: opts.offset }),
        signal,
      })
    })
  })
schedule.command('read <id>').description('Read one Schedule')
  .action(async (id: string) => {
    nonempty(id, 'Schedule id')
    await runCommand(async client => {
      if (typeof client.readSchedule !== 'function') return unsupportedCapability('readSchedule')
      return client.readSchedule(id, { signal })
    })
  })
schedule.command('history <id>').description('Read one bounded Schedule delivery history page')
  .option('--limit <n>', 'Delivery record limit (1-100, default 20)', integer(1))
  .option('--before <cursor>', 'Exclusive delivery cursor')
  .action(async (id: string, opts: { limit?: number; before?: string }) => {
    nonempty(id, 'Schedule id')
    const limit = scheduleHistoryLimit(opts.limit)
    if (opts.before !== undefined) nonempty(opts.before, 'history cursor')
    await runCommand(async client => {
      if (typeof client.readScheduleHistory !== 'function') return unsupportedCapability('readScheduleHistory')
      return client.readScheduleHistory(id, { limit, ...(opts.before === undefined ? {} : { before: opts.before }), signal })
    })
  })
schedule.command('create').description('Create one Schedule')
  .requiredOption('--title <text>', 'Schedule title')
  .addOption(new Option('--prompt <text>', 'Prompt delivered at each occurrence').conflicts('stdin'))
  .addOption(new Option('--stdin', 'Read UTF-8 prompt text from stdin').conflicts('prompt'))
  .requiredOption('--timing <json>', 'NativeScheduleTiming JSON (after, at, every, daily, weekly, cron or rrule)')
  .option('--target <json>', 'NativeScheduleTargetRequest JSON (session, new_once or new)')
  .action(async (opts: { title: string; prompt?: string; stdin?: boolean; timing: string; target?: string }) => {
    nonempty(opts.title, 'title')
    if (opts.prompt === undefined && !opts.stdin) throw inputError('Specify --prompt TEXT or --stdin')
    const prompt = opts.stdin ? await streamText(addAbortSignal(signal, process.stdin)) : opts.prompt!
    nonempty(prompt, 'prompt')
    const timing = scheduleTiming(opts.timing)
    const target = opts.target === undefined ? undefined : scheduleTarget(opts.target, value => value)
    const targetCwd = target !== undefined && target.kind !== 'session' && target.create?.cwd !== undefined ? target.create.cwd : undefined
    await runCommand(async (client, _status, discovery) => {
      if (typeof client.createSchedule !== 'function') return unsupportedCapability('createSchedule')
      if (discovery.apiVersion < 2 && usesScheduleWorkspaceId(target)) {
        return {
          kind: 'unsupported',
          code: 'CTL_SDK_CAPABILITY',
          message: 'Installed Native Client API 1 does not support schedule target.create.workspaceId; Native API 2 is required.',
        }
      }
      return client.createSchedule({ title: opts.title, prompt, timing, ...(target === undefined ? {} : { target }), signal })
    }, !opts.stdin, undefined, targetCwd === undefined ? undefined : { value: targetCwd, class: 'schedule' })
  })
schedule.command('edit <id>').description('Patch one Schedule; pass --expected-updated-at for explicit CAS')
  .option('--title <text>', 'Replacement title')
  .addOption(new Option('--prompt <text>', 'Replacement prompt').conflicts('stdin'))
  .addOption(new Option('--stdin', 'Read replacement UTF-8 prompt text from stdin').conflicts('prompt'))
  .option('--timing <json>', 'Replacement NativeScheduleTiming JSON')
  .option('--target <json>', 'Replacement NativeScheduleTargetRequest JSON')
  .option('--active <boolean>', 'true to resume or false to pause')
  .option('--expected-updated-at <value>', 'updatedAt from a prior real read, or null')
  .action(async (id: string, opts: {
    title?: string; prompt?: string; stdin?: boolean; timing?: string; target?: string; active?: string; expectedUpdatedAt?: string
  }) => {
    nonempty(id, 'Schedule id')
    const prompt = opts.stdin ? await streamText(addAbortSignal(signal, process.stdin)) : opts.prompt
    const patch = schedulePatch({ title: opts.title, prompt, timing: opts.timing, target: opts.target, active: opts.active }, value => value)
    const patchCwd = patch.target !== undefined && patch.target.kind !== 'session' && patch.target.create?.cwd !== undefined ? patch.target.create.cwd : undefined
    const expectedUpdatedAt = scheduleExpectedUpdatedAt(opts.expectedUpdatedAt)
    await runCommand(async (client, _status, discovery) => {
      if (typeof client.editSchedule !== 'function') return unsupportedCapability('editSchedule')
      if (discovery.apiVersion < 2 && usesScheduleWorkspaceId(patch.target)) {
        return {
          kind: 'unsupported',
          code: 'CTL_SDK_CAPABILITY',
          message: 'Installed Native Client API 1 does not support schedule target.create.workspaceId; Native API 2 is required.',
        }
      }
      return client.editSchedule(id, { patch, ...(expectedUpdatedAt === undefined ? {} : { expectedUpdatedAt }), signal })
    }, !opts.stdin, undefined, patchCwd === undefined ? undefined : { value: patchCwd, class: 'schedule' })
  })
schedule.command('run <id>').description('Request one immediate Schedule delivery (admission only, not Turn completion)')
  .action(async (id: string) => {
    nonempty(id, 'Schedule id')
    await runCommand(async client => {
      if (typeof client.runSchedule !== 'function') return unsupportedCapability('runSchedule')
      return client.runSchedule(id, { signal })
    })
  })

const signal = controller.signal
function integer(min: number): (value: string) => number {
  return value => {
    const parsed = Number(value)
    if (!/^-?\d+$/.test(value) || !Number.isSafeInteger(parsed) || parsed < min) {
      throw inputError(`Expected an integer >= ${min}, got ${JSON.stringify(value)}`)
    }
    return parsed
  }
}
function nonempty(value: string, name: string): string {
  if (!value.trim()) throw inputError(`${name} must not be empty`)
  return value
}
function readOptions<T extends object>(options: T): T & { signal: AbortSignal } {
  return { ...options, signal }
}

// For SDK operations without a caller signal, interruption closes our root
// and joins the SDK's settlement. It is not a business cancellation.
async function untilInterrupted<T>(client: NativeRoot, action: () => Promise<T>, lifetime = signal): Promise<T> {
  let closing: Promise<void> | undefined
  const abort = () => { closing = client.close().catch(cleanupFailure) }
  lifetime.addEventListener('abort', abort, { once: true })
  try {
    lifetime.throwIfAborted()
    return await action()
  }
  finally {
    lifetime.removeEventListener('abort', abort)
    await closing
  }
}
const notDispatched = (): NativeNotDispatchedFailure => ({ kind: 'not-dispatched', code: 'CTL_INTERRUPTED', message: 'Interrupted before dispatch.' })
async function invoke(client: NativeRoot, action: () => Promise<Result>): Promise<Result> {
  if (signal.aborted) return notDispatched()
  return untilInterrupted(client, action)
}
async function owned(client: NativeRoot, id: string, action: (session: NativeSession) => Promise<Result>, lifetime = signal, scope?: NativeOpenSessionOptions): Promise<Result> {
  if (lifetime.aborted) return notDispatched()
  const opened = await untilInterrupted(client, async () => {
    if (scope === undefined) return client.openSession(id)
    try {
      const result = await client.openSession(id, scope)
      return result.kind === 'ok' ? result : { ...result, message: 'Scoped contribution acquisition failed.' }
    } catch (error) {
      throw new CliError(codeOf(error) ?? 'CTL_FAILED', 'Scoped contribution acquisition failed.', errorExit(error))
    }
  }, lifetime)
  if (opened.kind !== 'ok') return opened
  return await withSession(opened.value, handle => lifetime.aborted ? Promise.resolve(notDispatched()) : action(handle), cleanupFailure)
}

// Sample the official registry before opening a Session for an ordinary write.
// This is Client admission, not an atomic Host write fence.
async function archiveAdmission(client: NativeRoot, id: string, lifetime = signal): Promise<Result | undefined> {
  if (lifetime.aborted) return notDispatched()
  const roster = await untilInterrupted(client, () => client.listWorkspaces(), lifetime)
  if (roster.kind !== 'ok') return roster
  if (roster.value.archivedSessionIds.includes(id)) {
    return { kind: 'rejected', code: 'CTL_SESSION_ARCHIVED', message: 'Session is archived; unarchive it before writing.' }
  }
}

async function ownedWrite(client: NativeRoot, id: string, action: (session: NativeSession) => Promise<Result>): Promise<Result> {
  return await archiveAdmission(client, id) ?? owned(client, id, action)
}

const parentOption = 'Open/retain the direct parent to address a continuable child'
function validateParent(id: string, parent: string | undefined): void {
  nonempty(id, 'Session id')
  if (parent !== undefined) {
    nonempty(parent, 'Parent Session id')
    if (id === parent) throw inputError('Child and parent Session ids must differ')
  }
}
const childUnavailable = (message = 'The current direct child address is unavailable.'): Result => ({
  kind: 'unavailable', code: 'CTL_CHILD_ADDRESS_UNAVAILABLE', message,
})
const parentMismatch = (): Result => ({
  kind: 'rejected', code: 'CTL_CHILD_PARENT_MISMATCH', message: 'The sampled address does not identify a direct child of the supplied parent.',
})
const childModeUnsupported = (): Result => ({
  kind: 'unsupported', code: 'CTL_CHILD_MODE_UNSUPPORTED', message: 'Only continuable native children are supported.',
})

async function withChildAddress(
  client: NativeRoot, id: string, parent: string,
  action: (checkGeneration: () => Result | undefined) => Promise<Result>,
): Promise<Result> {
  const initial = client.status()
  if (initial.kind !== 'ok') return initial
  const generation = initial.value.generationId
  if (initial.value.sessionAccess === 'expired') return {
    kind: 'stale', code: 'NATIVE_GENERATION_STALE', message: 'The Client generation has expired.',
  }
  if (initial.value.transport !== 'connected' || initial.value.sessionAccess !== 'current' || generation === undefined) {
    return childUnavailable()
  }
  const checkGeneration = (): Result | undefined => {
    if (signal.aborted) return notDispatched()
    const now = client.status()
    if (now.kind !== 'ok') return now
    if (now.value.generationId !== generation || now.value.sessionAccess !== 'current') {
      return { kind: 'stale', code: 'NATIVE_GENERATION_STALE', message: 'The child address generation has expired.' }
    }
    if (now.value.transport !== 'connected') return childUnavailable()
  }
  return owned(client, parent, async handle => {
    const sample = await observeSnapshots<NativeSubagentSnapshot>(listener => handle.observeSubagents(listener), signal)
    if (sample.kind === 'unavailable') return childUnavailable(sample.code + ': ' + sample.message)
    if (sample.kind !== 'ok') return sample
    const { parentSessionId, parentAvailable, descendants } = sample.value
    if (parentSessionId !== parent) return parentMismatch()
    if (!parentAvailable) return childUnavailable()
    const child = descendants.find(row => row.id === id)
    if (!child || child.kind !== 'child') return childUnavailable()
    if (child.parentId !== parent || child.depth !== 1) return parentMismatch()
    if (child.mode !== 'continuable') return childModeUnsupported()
    return action(checkGeneration)
  })
}

async function addressedRead(client: NativeRoot, id: string, parent: string | undefined, action: () => Promise<Result>): Promise<Result> {
  if (parent === undefined) return action()
  return withChildAddress(client, id, parent, async checkGeneration => {
    const result = await action()
    return result.kind === 'ok' ? checkGeneration() ?? result : result
  })
}

async function addressedOwned(
  client: NativeRoot, id: string, parent: string | undefined, write: boolean,
  action: (session: NativeSession) => Promise<Result>,
): Promise<Result> {
  if (parent === undefined) return write ? ownedWrite(client, id, action) : owned(client, id, action)
  return withChildAddress(client, id, parent, async checkGeneration => {
    if (write) {
      const failure = await archiveAdmission(client, id)
      if (failure) return failure
    }
    return owned(client, id, async child => {
      const failure = checkGeneration()
      if (failure) return failure
      const snapshot = child.snapshot()
      if (snapshot.kind !== 'ok') return snapshot
      const address = snapshot.value.subagent
      if (snapshot.value.removed || snapshot.value.openState !== 'open' || !address) return childUnavailable()
      if (address.childSessionId !== id || address.parentSessionId !== parent) return parentMismatch()
      if (address.mode !== 'continuable') return childModeUnsupported()
      // Once dispatched, return the actual write receipt, even if the address expires.
      return action(child)
    })
  })
}

const session = program.command('session').description('Read, send to, or observe an existing Session')
session.command('policy <id>').description('Read the independent live-only Session policy (no policy mutation)')
  .action(async (id: string) => {
    nonempty(id, 'Session id')
    await runCommand(async client => {
      return client.readSessionPolicy(id, { signal })
    })
  })
type SessionFilters = { workspace?: string; running?: boolean; idle?: boolean; archived?: boolean; unarchived?: boolean }

async function readRoster(client: NativeRoot, filters: SessionFilters): Promise<NativeCancellableReadResult<readonly NativeSessionSummary[]>> {
  const roster = await client.listSessions({ signal })
  if (roster.kind !== 'ok') return roster
  let rows = roster.value
  if (filters.workspace !== undefined || filters.archived || filters.unarchived) {
    if (signal.aborted) return notDispatched()
    const registry = await untilInterrupted(client, () => client.listWorkspaces())
    if (registry.kind !== 'ok') return registry
    if (filters.workspace !== undefined) {
      const workspace = registry.value.items.find(row => row.workspaceId === filters.workspace)
      if (!workspace) return { kind: 'rejected', code: 'CTL_WORKSPACE_NOT_IN_ROSTER', message: 'Workspace is not in the sampled registry.' }
      const members = new Set(workspace.sessionIds)
      rows = rows.filter(row => members.has(row.sessionId))
    }
    if (filters.archived || filters.unarchived) {
      const archived = new Set(registry.value.archivedSessionIds)
      rows = rows.filter(row => archived.has(row.sessionId) === Boolean(filters.archived))
    }
  }
  if (filters.running || filters.idle) rows = rows.filter(row => row.running === Boolean(filters.running))
  return rows === roster.value ? roster : { kind: 'ok', value: rows }
}

session.command('list').description('List Sessions in Host order')
  .option('--workspace <id>', 'Filter by exact Workspace membership')
  .addOption(new Option('--running', 'Filter to roster running=true').conflicts('idle'))
  .addOption(new Option('--idle', 'Filter to roster running=false (not request completion)').conflicts('running'))
  .addOption(new Option('--archived', 'Filter by the official archive set').conflicts('unarchived'))
  .addOption(new Option('--unarchived', 'Exclude the official archive set').conflicts('archived'))
  .action(async (opts: SessionFilters) => {
    if (opts.workspace !== undefined) nonempty(opts.workspace, 'Workspace id')
    await runCommand(client => readRoster(client, opts))
  })

session.command('attention [ids...]').description('Sample pending input categories without opening Sessions; requires an explicit scope')
  .option('--workspace <id>', 'Sample Sessions in this Workspace')
  .option('--all', 'Explicitly sample the entire Session roster')
  .action(async (ids: string[], opts: { workspace?: string; all?: boolean }) => {
    if (Number(ids.length > 0) + Number(opts.workspace !== undefined) + Number(Boolean(opts.all)) !== 1) {
      throw inputError('Specify Session ids, --workspace ID, or --all (exactly one scope)')
    }
    if (opts.workspace !== undefined) nonempty(opts.workspace, 'Workspace id')
    for (const id of ids) nonempty(id, 'Session id')
    await runCommand(async client => {
      const roster = await readRoster(client, { workspace: opts.workspace })
      if (roster.kind !== 'ok') return roster
      const known = new Set(roster.value.map(row => row.sessionId))
      const targets = ids.length ? [...new Set(ids)] : [...known]
      const items: { sessionId: string; result: Result }[] = []
      for (const sessionId of targets) {
        let result: Result
        if (signal.aborted) result = notDispatched()
        else if (!known.has(sessionId)) result = { kind: 'rejected', code: 'CTL_SESSION_NOT_IN_ROSTER', message: 'Session is not in the sampled roster.' }
        else {
          try {
            const sample = await client.readSessionState(sessionId, { signal })
            if (sample.kind !== 'ok') result = sample
            else {
              const { pendingInput, running, active, cursor } = sample.value
              result = { kind: 'ok', value: { pendingInput, running, active, cursor } }
            }
          } catch (error) { result = errorResult(error) }
        }
        items.push({ sessionId, result })
      }
      const value = { items }
      return items.some(item => item.result.kind !== 'ok')
        ? { kind: 'unavailable', code: 'CTL_ATTENTION_INCOMPLETE', message: 'Some Session states could not be sampled.', value }
        : { kind: 'ok', value }
    })
  })
async function searchMetadata(client: NativeRoot, query: string): Promise<Result> {
  const sessions = await client.listSessions({ signal })
  if (sessions.kind !== 'ok') return sessions
  if (signal.aborted) return notDispatched()
  const workspaces = await untilInterrupted(client, () => client.listWorkspaces())
  if (workspaces.kind !== 'ok') return workspaces
  const needle = query.trim().toLowerCase()
  const matches = (value: string | undefined) => value?.toLowerCase().includes(needle) ?? false
  const members = new Set(workspaces.value.items
    .filter(row => matches(row.title) || matches(row.path))
    .flatMap(row => row.sessionIds))
  return { kind: 'ok', value: { items: sessions.value.filter(row =>
    matches(row.sessionId) || matches(row.title) || matches(row.cwd) || members.has(row.sessionId)) } }
}

function unsupportedCapability(method: string): Result {
  return { kind: 'unsupported', code: 'CTL_SDK_CAPABILITY', message: `Installed Native Client does not support ${method}` }
}
function unsupportedLiveInteraction(): Result {
  return { kind: 'unsupported', code: 'CTL_SDK_CAPABILITY', message: 'Installed Native Client does not support live-query interactions' }
}
function searchArchived(value: string): NativeSessionSearchArchived {
  if (value === 'exclude' || value === 'include' || value === 'only') return value
  throw inputError(`Expected --archived to be exclude, include, or only, got ${JSON.stringify(value)}`)
}
function collectSeen(value: string, previous: string[]): string[] {
  nonempty(value, '--seen Session id')
  return [...previous, value]
}
async function searchContent(
  client: NativeRoot,
  discovery: Discovery,
  query: string,
  options: Omit<NativeSessionSearchOptions, 'signal'>,
): Promise<Result> {
  if (typeof client.searchSessions !== 'function') return unsupportedCapability('searchSessions')
  if (discovery.apiVersion < 2 && Object.keys(options).length > 0) {
    return {
      kind: 'unsupported',
      code: 'CTL_SDK_CAPABILITY',
      message: 'Installed Native Client API 1 does not support content search filter or continuation options; Native API 2 is required.',
    }
  }
  const result = await client.searchSessions(query, Object.keys(options).length > 0 ? { ...options, signal } : { signal })
  if (result.kind === 'ok' && result.value.available === false) {
    return {
      kind: 'unavailable',
      code: 'CTL_SEARCH_UNAVAILABLE',
      message: 'Host content search is unavailable.',
      value: result.value,
    }
  }
  return result
}

session.command('search <query>').description('Search Session metadata (no content index required)')
  .addOption(new Option('--content', 'Search indexed message content only').conflicts('all'))
  .addOption(new Option('--all', 'Search metadata and indexed content separately').conflicts('content'))
  .option('--archived <mode>', 'Content search archive filter: exclude, include (default), or only (API 2; requires --content or --all)', searchArchived)
  .option('--expanded', 'Request the larger official bounded content search window (API 2; requires --content or --all)')
  .option('--seen <id>', 'Skip a previously returned Session id when paging content search (repeatable; API 2; requires --content or --all)', collectSeen, [])
  .option('--continuation', 'Continue an existing content search without a new discovery sweep (API 2; requires --content or --all)')
  .action(async (query: string, opts: { content?: boolean; all?: boolean; archived?: NativeSessionSearchArchived; expanded?: boolean; seen: string[]; continuation?: boolean }) => {
    nonempty(query, 'query')
    const hasContentOptions = opts.archived !== undefined || opts.expanded === true || opts.seen.length > 0 || opts.continuation === true
    if (hasContentOptions && !opts.content && !opts.all) throw inputError('--archived, --expanded, --seen and --continuation require --content or --all')
    const contentOptions: Omit<NativeSessionSearchOptions, 'signal'> = {
      ...(opts.archived === undefined ? {} : { archived: opts.archived }),
      ...(opts.expanded === true ? { expanded: true } : {}),
      ...(opts.seen.length > 0 ? { seen: [...opts.seen] } : {}),
      ...(opts.continuation === true ? { continuation: true } : {}),
    }
    await runCommand(async (client, _status, discovery) => {
      if (opts.content) return searchContent(client, discovery, query, contentOptions)
      const metadata = await searchMetadata(client, query)
      if (!opts.all) return metadata
      const content = signal.aborted ? notDispatched() : await searchContent(client, discovery, query, contentOptions)
      const outcome = metadata.kind !== 'ok' ? metadata : content
      return { ...outcome, value: { metadata, content } }
    })
  })

const queue = program.command('queue').description('Read or change the official Session inbox')
queue.command('list <id>').description('Read passive queue state (null means no live Agent)')
  .action(async (id: string) => {
    nonempty(id, 'Session id')
    await runCommand(async client => {
      return client.readSessionState(id, { signal })
    })
  })
queue.command('edit <id> <item> <text>').description('Edit a queued text-only inbox item')
  .action(async (id: string, item: string, text: string) => {
    nonempty(id, 'Session id'); nonempty(item, 'queue item id'); nonempty(text, 'text')
    await runCommand(client => ownedWrite(client, id, async handle => {
      const state = await client.readSessionState(id, { signal })
      if (state.kind !== 'ok') return state
      const original = state.value.queue?.find(entry => entry.id === item && entry.placement === 'queued')
      if (original === undefined) return { kind: 'rejected', code: 'CTL_QUEUE_ITEM_NOT_QUEUED', message: 'The item is not currently queued.' }
      if (original.content.length === 0 || !original.content.every(block =>
        typeof block === 'object' && block !== null && !Array.isArray(block) && 'type' in block
        && block.type === 'text' && 'text' in block && typeof block.text === 'string')) {
        return { kind: 'rejected', code: 'CTL_QUEUE_ITEM_NOT_TEXT', message: 'Only text-only queued items can be edited; original content was not replaced.' }
      }
      return invoke(client, () => handle.updateQueue(item, { kind: 'edit', content: [{ type: 'text', text }] }))
    }))
  })
for (const kind of ['remove', 'steer'] as const) {
  queue.command(kind + ' <id> <item>').description(kind === 'remove' ? 'Remove an inbox item' : 'Move an inbox item to steering')
    .action(async (id: string, item: string) => {
      nonempty(id, 'Session id'); nonempty(item, 'queue item id')
      await runCommand(client => ownedWrite(client, id, handle => {
        return invoke(client, () => handle.updateQueue(item, { kind }))
      }))
    })
}
queue.command('resume <id>').description('Resume a stopped pending inbox on an idle Agent (admission only)')
  .action(async (id: string) => {
    nonempty(id, 'Session id')
    await runCommand((client, _status, discovery) => {
      if (discovery.apiVersion < 2) return Promise.resolve(unsupportedCapability('resumeQueue'))
      return ownedWrite(client, id, handle => {
        if (typeof handle.resumeQueue !== 'function') return Promise.resolve(unsupportedCapability('resumeQueue'))
        return invoke(client, () => handle.resumeQueue())
      })
    })
  })
const job = program.command('job').description('Observe Session-owned and unowned Jobs')
job.command('list <id>').description('Read one official whole-set Job roster')
  .action(async (id: string) => {
    nonempty(id, 'Session id')
    await runCommand(client => {
      return observeSnapshots(listener => client.observeJobs(id, listener), signal)
    })
  })
for (const name of ['follow', 'logs'] as const) {
  job.command(name + ' <id> <job-id>').description(name === 'follow' ? 'Follow official Job output until terminal status' : 'Read retained Job output through the opening high-water offset')
    .option('--from <byte>', 'Absolute UTF-8 byte offset', integer(0))
    .action(async (id: string, jobId: string, opts: { from?: number }) => {
      streaming = true
      nonempty(id, 'Session id'); nonempty(jobId, 'Job id')
      await runCommand(client => {
        return observeJob(client, id, jobId, opts.from, name === 'logs', signal, emitFrame)
      })
    })
}
job.command('stop <id> <job-id>').description('Request human Job kill (admission only)')
  .action(async (id: string, jobId: string) => {
    nonempty(id, 'Session id'); nonempty(jobId, 'Job id')
    await runCommand(client => {
      return invoke(client, () => client.stopJob(id, jobId))
    })
  })
const subagent = program.command('subagent').description('Observe descendants of an owned Session')
subagent.command('list <id>').description('Read one descendant snapshot')
  .option('--running', 'Keep running children and diagnostic entries')
  .action(async (id: string, opts: { running?: boolean }) => {
    nonempty(id, 'Session id')
    await runCommand(client => owned(client, id, async handle => {
      const result = await observeSnapshots<NativeSubagentSnapshot>(listener => handle.observeSubagents(listener), signal)
      if (!opts.running || result.kind !== 'ok') return result
      const snapshot = result.value
      return { kind: 'ok', value: {
        ...snapshot,
        descendants: snapshot.descendants.filter(entry => entry.kind === 'diagnostic' || entry.activity === 'running'),
      } }
    }))
  })
subagent.command('follow <id>').description('Observe descendant snapshots as NDJSON')
  .action(async (id: string) => {
    streaming = true
    nonempty(id, 'Session id')
    await runCommand(client => owned(client, id, handle => {
      return observeSnapshots(listener => handle.observeSubagents(listener), signal, emitFrame)
    }))
  })

const model = program.command('model').description('Inspect or select the official Session model')
const preset = program.command('preset').description('Inspect or select the official Agent preset')
const permission = program.command('permission').description('Inspect or select the official permission preset')
const plan = program.command('plan').description('Inspect or select official Plan mode')
for (const [resource, method] of [[model, 'modelCatalog'], [preset, 'listPresets'], [permission, 'permissionCatalog']] as const) {
  resource.command('list').description('Read this independent official catalog')
    .action(async () => runCommand(client => {
      return invoke(client, () => client[method]())
    }))
}
for (const [resource, keys] of [
  [model, ['modelSelection', 'currentModel']],
  [preset, ['agentPreset']],
  [permission, ['permissions']],
  [plan, ['plan']],
] as const satisfies readonly (readonly [Command, readonly (keyof NativeSessionConfiguration)[]])[]) {
  resource.command('get <id>').description('Read this exact passive configuration projection')
    .action(async (id: string) => {
      nonempty(id, 'Session id')
      await runCommand(async client => {
        const result = await client.readConfiguration(id, { signal })
        if (result.kind !== 'ok') return result
        const fields = keys.filter(key => result.value[key] !== undefined)
        if (fields.length === 0) return { kind: 'unavailable', code: 'CTL_CONFIGURATION_UNAVAILABLE', message: 'The requested official configuration projection is absent.' }
        return { kind: 'ok', value: Object.fromEntries(fields.map(key => [key, result.value[key]])) }
      })
    })
}
model.command('set <id> <provider> <model>').description('Select the Session model (the Host may also save its default)')
  .option('--reasoning-effort <id>', 'Official reasoning effort id')
  .action(async (id: string, provider: string, modelId: string, opts: { reasoningEffort?: string }) => {
    nonempty(id, 'Session id'); nonempty(provider, 'provider'); nonempty(modelId, 'model')
    if (opts.reasoningEffort !== undefined) nonempty(opts.reasoningEffort, 'reasoning effort')
    await runCommand(client => ownedWrite(client, id, handle => {
      return invoke(client, () => handle.selectModel({ provider, model: modelId, reasoningEffort: opts.reasoningEffort }))
    }))
  })
preset.command('set <id> <preset>').description('Select an official Agent preset')
  .action(async (id: string, presetId: string) => {
    nonempty(id, 'Session id'); nonempty(presetId, 'preset id')
    await runCommand(client => ownedWrite(client, id, handle => {
      return invoke(client, () => handle.selectPreset(presetId))
    }))
  })
permission.command('set <id> <preset>').description('Select an official permission preset')
  .action(async (id: string, presetId: string) => {
    nonempty(id, 'Session id'); nonempty(presetId, 'permission preset id')
    await runCommand(client => ownedWrite(client, id, handle => {
      return invoke(client, () => handle.selectPermissionPreset(presetId))
    }))
  })
plan.command('set <id> <mode>').description('Request official Plan mode (on or off; may be queued)')
  .action(async (id: string, mode: string) => {
    nonempty(id, 'Session id')
    if (mode !== 'on' && mode !== 'off') throw inputError('Plan mode must be on or off')
    await runCommand(client => ownedWrite(client, id, handle => {
      return invoke(client, () => handle.selectPlanMode(mode === 'on'))
    }))
  })

session.command('create').description('Create a Session in an explicit Host location or the Host default')
  .addOption(new Option('--workspace <id>', 'Official Workspace id').conflicts('cwd'))
  .addOption(new Option('--cwd <path>', 'Create or reuse the Workspace for this absolute Host path').conflicts('workspace'))
  .option('--preset <id>', 'Agent preset')
  .option('--id <id>', 'Explicit requested Session id')
  .option('--title <text>', 'Rename the created Session after the create commit')
  .action(async (opts: { workspace?: string; cwd?: string; preset?: string; id?: string; title?: string }) => {
    const input = {
      workspaceId: opts.workspace === undefined ? undefined : nonempty(opts.workspace, 'Workspace id'),
      agentPreset: opts.preset === undefined ? undefined : nonempty(opts.preset, 'preset id'),
      sessionId: opts.id === undefined ? undefined : nonempty(opts.id, 'Session id'),
    }
    const cwd = opts.cwd
    const title = opts.title === undefined ? undefined : nonempty(opts.title, 'title')
    let renameThrownExit: number | undefined
    await runCommand(async client => {
      let created: Result
      let workspaceReceipt: unknown
      if (cwd === undefined) {
        created = await invoke(client, () => client.createSession(input))
      } else {
        if (signal.aborted) return notDispatched()
        const resolved = await untilInterrupted(client, () => client.createWorkspace(cwd))
        if (resolved.kind !== 'committed') return { ...resolved, phase: 'workspace' }
        // Preserve this independent commit even if Session creation cannot settle.
        try {
          created = await invoke(client, () => client.createSession({ ...input, workspaceId: resolved.value.workspace.workspaceId }))
        } catch (error) {
          process.stderr.write(JSON.stringify(resolved) + '\n')
          throw error
        }
        workspaceReceipt = resolved.value
        if (created.kind !== 'committed' || title === undefined) return { ...created, workspace: resolved.value }
      }
      if (title === undefined) return created
      if (created.kind !== 'committed') return created
      const createdReceipt = created
      const actualId = (created.value as { sessionId: string }).sessionId
      const withWorkspace = workspaceReceipt === undefined ? {} : { workspace: workspaceReceipt }
      try {
        const renamed = await ownedWrite(client, actualId, handle => invoke(client, () => handle.rename(title)))
        if (renamed.kind === 'committed') {
          const value = renamed.value as { title: string; seq: number }
          return { kind: 'committed', value: { sessionId: actualId, title: value.title, seq: value.seq }, ...withWorkspace }
        }
        return { ...renamed, phase: 'rename', sessionId: actualId, creation: createdReceipt, ...withWorkspace }
      } catch (error) {
        renameThrownExit = errorExit(error)
        return { ...errorResult(error), phase: 'rename', sessionId: actualId, creation: createdReceipt, ...withWorkspace }
      }
    }, true, undefined, cwd === undefined ? undefined : { value: cwd, class: 'workspace' })
    if (renameThrownExit !== undefined) resultExit = renameThrownExit
  })
session.command('fork <id>').description('Fork a Session at its latest cut or an explicit source sequence')
  .option('--at-seq <n>', 'Non-negative source history sequence cut', integer(0))
  .action(async (id: string, opts: { atSeq?: number }) => {
    nonempty(id, 'Session id')
    await runCommand(async client => {
      if (typeof client.forkSession !== 'function') return unsupportedCapability('forkSession')
      return client.forkSession(id, { ...(opts.atSeq === undefined ? {} : { atSeq: opts.atSeq }), signal })
    })
  })
session.command('rename <id> <title>').description('Rename a Session')
  .action(async (id: string, title: string) => {
    nonempty(id, 'Session id'); nonempty(title, 'title')
    await runCommand(client => ownedWrite(client, id, handle => {
      return invoke(client, () => handle.rename(title))
    }))
  })
for (const [name, archived] of [['archive', true], ['unarchive', false]] as const) {
  session.command(name + ' <id>').description(archived ? 'Archive a Session without stopping or deleting it' : 'Remove a Session from the archive set')
    .action(async (id: string) => {
      nonempty(id, 'Session id')
      await runCommand(client => {
        return invoke(client, () => client.setSessionArchived(id, archived))
      })
    })
}
session.command('cancel <id>').description('Request Agent cancellation (admission only)')
  .option('--parent <id>', parentOption)
  .action(async (id: string, opts: { parent?: string }) => {
    validateParent(id, opts.parent)
    await runCommand(client => addressedOwned(client, id, opts.parent, false, handle => {
      return invoke(client, () => handle.cancel())
    }))
  })
const workspace = program.command('workspace').description('Manage official Host Workspaces')
workspace.command('list').description('Read Workspaces, membership and global archive/pin sets')
  .option('--path <host-path>', 'Filter by exact official Workspace path')
  .option('--no-sessions', 'Project Workspaces to a sessionCount instead of sessionIds')
  .action(async (opts: { path?: string; sessions?: boolean }) => {
    const path = opts.path
    const noSessions = opts.sessions === false
    await runCommand(async client => {
      const result = await invoke(client, () => client.listWorkspaces())
      if (result.kind !== 'ok' || (path === undefined && !noSessions)) return result
      const roster = result.value as NativeWorkspaceRoster
      const items = path === undefined ? roster.items : roster.items.filter(item => item.path === path)
      return { kind: 'ok', value: {
        ...roster,
        items: noSessions
          ? items.map(item => ({
            workspaceId: item.workspaceId,
            path: item.path,
            title: item.title,
            ...(item.environmentId === undefined ? {} : { environmentId: item.environmentId }),
            ...(item.additionalPaths === undefined ? {} : { additionalPaths: item.additionalPaths }),
            sessionCount: item.sessionIds.length,
          }))
          : items,
      } }
    }, true, undefined, path === undefined ? undefined : { value: path, class: 'workspace' })
  })
workspace.command('create <path>').description('Create a Workspace at an absolute Host path')
  .action(async (path: string) => {
    await runCommand(client => {
      return invoke(client, () => client.createWorkspace(path))
    }, true, undefined, { value: path, class: 'workspace' })
  })
function nonemptyHostPath(value: string): string {
  if (!value.trim() || value.includes('\0')) throw inputError('Directory path must not be empty or contain NUL bytes')
  return value
}
const workspaceEnv = workspace.command('env').description('Update or check Host Workspace environment directories')
workspaceEnv.command('update <environment-id> <paths...>')
  .description('Replace a saved environment directory list (first path is main directory)')
  .action(async (environmentId: string, paths: string[]) => {
    nonempty(environmentId, 'environment id')
    if (paths.length === 0) throw inputError('At least one Host directory path is required')
    const validated = paths.map(nonemptyHostPath)
    const resources: NativeWorkspaceEnvironmentResource[] = validated.map(path => ({ kind: 'dir', path }))
    await runCommand(async (client, _status, discovery) => {
      if (discovery.apiVersion < 2 || typeof client.updateWorkspaceEnvironment !== 'function') {
        return unsupportedCapability('updateWorkspaceEnvironment')
      }
      return invoke(client, () => client.updateWorkspaceEnvironment(environmentId, resources))
    }, true, undefined, validated.map(value => ({ value, class: 'workspace' as const })))
  })
workspaceEnv.command('check [paths...]')
  .description('Check which candidate Host directory paths are currently unavailable')
  .action(async (paths: string[]) => {
    const validated = paths.map(nonemptyHostPath)
    const resources: NativeWorkspaceEnvironmentResource[] = validated.map(path => ({ kind: 'dir', path }))
    await runCommand(async (client, _status, discovery) => {
      if (discovery.apiVersion < 2 || typeof client.checkWorkspaceEnvironmentResources !== 'function') {
        return unsupportedCapability('checkWorkspaceEnvironmentResources')
      }
      return client.checkWorkspaceEnvironmentResources(resources, { signal })
    })
  })
session.command('info <id>').description('Read passive Session metadata')
  .option('--parent <id>', parentOption)
  .action(async (id: string, opts: { parent?: string }) => {
    validateParent(id, opts.parent)
    await runCommand(client => addressedRead(client, id, opts.parent, async () => {
      return client.readSessionInfo(id, { signal })
    }))
  })
session.command('status <id>').description('Read passive Session state and queue')
  .option('--parent <id>', parentOption)
  .action(async (id: string, opts: { parent?: string }) => {
    validateParent(id, opts.parent)
    await runCommand(client => addressedRead(client, id, opts.parent, async () => {
      return client.readSessionState(id, { signal })
    }))
  })
session.command('snapshot <id>').description('Open/retain one Session, read its current complete snapshot, then release it; projections may be unavailable')
  .action(async (id: string) => {
    nonempty(id, 'Session id')
    await runCommand(client => owned(client, id, async handle => {
      return handle.snapshot()
    }))
  })
session.command('read <id>').description('Read a passive history page')
  .option('--parent <id>', parentOption)
  .option('--before-seq <n>', 'Exclusive earlier sequence', integer(0))
  .option('--through-seq <n>', 'Fixed inclusive history cut', integer(-1))
  .option('--max-messages <n>', 'Page message bound', integer(1))
  .option('--min-messages <n>', 'Turn window minimum messages', integer(1))
  .option('--min-turns <n>', 'Turn window minimum turns', integer(1))
  .option('--compact', 'Project canonical records into a compact view')
  .action(async (id: string, opts: { parent?: string; beforeSeq?: number; throughSeq?: number; maxMessages?: number; minMessages?: number; minTurns?: number; compact?: boolean }) => {
    validateParent(id, opts.parent)
    const { parent, minMessages, minTurns, compact, ...page } = opts
    if ((minMessages === undefined) !== (minTurns === undefined)) throw inputError('--min-messages and --min-turns must be provided together')
    if (minMessages !== undefined && page.maxMessages !== undefined && minMessages > page.maxMessages) {
      throw inputError('--min-messages exceeds the page message bound')
    }
    const options: NativeHistoryOptions = { ...page, ...(minMessages === undefined || minTurns === undefined ? {} : { turnWindow: { minMessages, minTurns } }) }
    await runCommand(async client => {
      const result = await addressedRead(client, id, parent, async () => client.readSession(id, readOptions(options)))
      return compact ? compactReadResult(result) : result
    })
  })
session.command('deliverables <id>').description('Read canonical deliverables/presented history declarations across a fixed cut')
  .option('--parent <id>', parentOption)
  .option('--before-seq <n>', 'Exclusive earlier sequence', integer(0))
  .option('--through-seq <n>', 'Fixed inclusive history cut', integer(-1))
  .option('--max-messages <n>', 'Per-page message bound', integer(1))
  .option('--page-limit <n>', 'Maximum history pages (default 10)', integer(1))
  .action(async (id: string, opts: { parent?: string; beforeSeq?: number; throughSeq?: number; maxMessages?: number; pageLimit?: number }) => {
    validateParent(id, opts.parent)
    const { parent, ...read } = opts
    await runCommand(client => addressedRead(client, id, parent, async () => {
      return readDeliverables(client, id, { ...read, pageLimit: read.pageLimit ?? 10, signal })
    }))
  })
session.command('wait <id>').description('Wait for Session idle, input required, or timeout (not prompt completion)')
  .option('--timeout-ms <n>', 'Host wait bound in milliseconds', integer(0))
  .option('--after-seq <n>', 'Output after this sequence', integer(-1))
  .option('--max-messages <n>', 'Output message bound', integer(1))
  .addOption(new Option('--compact', 'Project canonical output records into a compact view').conflicts('output'))
  .addOption(new Option('--no-output', 'Omit output using an official maxMessages=1 request').conflicts(['maxMessages', 'compact']))
  .action(async (id: string, opts: { timeoutMs?: number; afterSeq?: number; maxMessages?: number; compact?: boolean; output?: boolean }) => {
    nonempty(id, 'Session id')
    const { compact, output, ...waitOptions } = opts
    const noOutput = output === false
    await runCommand(async client => {
      const result = await client.waitSession(id, readOptions(noOutput ? { ...waitOptions, maxMessages: 1 } : waitOptions))
      if (noOutput) return omitWaitOutput(result)
      return compact ? compactWaitResult(result) : result
    })
  })
type WaitAnyOptions = { timeoutMs?: number; afterSeq?: number; maxMessages?: number; compact?: boolean; output?: boolean }
type WaitAnyDisposition = 'completed' | 'cancelled-after-winner' | 'cancelled-by-caller'
type WaitAnyItem = { readonly sessionId: string; readonly disposition: WaitAnyDisposition; readonly result: Result }
type WaitAnyWinner = { readonly sessionId: string; readonly reason: 'idle' | 'input-required' }
function waitReason(result: Result): string | undefined {
  const value = result.value
  return result.kind === 'ok' && typeof value === 'object' && value !== null
    && 'reason' in value && typeof value.reason === 'string' ? value.reason : undefined
}
function waitCancellation(result: Result): boolean {
  return (result.kind === 'unavailable' && result.code === 'NATIVE_READ_CANCELLED')
    || (result.kind === 'not-dispatched' && result.code === 'NATIVE_READ_NOT_DISPATCHED')
}
session.command('wait-any <ids...>').description('Wait on independent passive reads; first idle or input-required wins')
  .option('--timeout-ms <n>', 'Host wait bound in milliseconds for each target', integer(0))
  .option('--after-seq <n>', 'Output after this sequence for each target', integer(-1))
  .option('--max-messages <n>', 'Output message bound for each target', integer(1))
  .addOption(new Option('--compact', 'Project each ok target into a compact view').conflicts('output'))
  .addOption(new Option('--no-output', 'Omit each ok target output using an official maxMessages=1 request').conflicts(['maxMessages', 'compact']))
  .action(async (ids: string[], opts: WaitAnyOptions) => {
    for (const id of ids) nonempty(id, 'Session id')
    const targets = [...new Set(ids)]
    const { compact, output: outputOption, ...waitOptions } = opts
    const noOutput = outputOption === false
    let launched = false
    let abortOrigin: 'winner' | 'caller' | undefined
    if (signal.aborted) {
      output({ kind: 'not-dispatched', code: 'CTL_INTERRUPTED', message: 'Interrupted before dispatch.', value: { items: [] } })
      return
    }
    let result: Result
    try {
      result = await executeCommand(async client => {
        const race = new AbortController()
        const onParentAbort = (): void => { abortOrigin ??= 'caller'; race.abort() }
        signal.addEventListener('abort', onParentAbort, { once: true })
        try {
          if (signal.aborted) {
            onParentAbort()
            return { kind: 'not-dispatched', code: 'CTL_INTERRUPTED', message: 'Interrupted before dispatch.', value: { items: [] } }
          }
          launched = true
          const items = new Array<WaitAnyItem>(targets.length)
          let winner: WaitAnyWinner | undefined
          const tasks = targets.map((sessionId, index) => (async () => {
            let result: Result
            try {
              result = await client.waitSession(sessionId, { ...waitOptions, ...(noOutput ? { maxMessages: 1 } : {}), signal: race.signal })
            } catch (error) {
              result = errorResult(error)
            }
            const reason = waitReason(result)
            if (winner === undefined && !signal.aborted && (reason === 'idle' || reason === 'input-required')) {
              winner = { sessionId, reason }
              abortOrigin ??= 'winner'
              race.abort()
            }
            const disposition: WaitAnyDisposition = !waitCancellation(result) ? 'completed'
              : abortOrigin === 'winner' ? 'cancelled-after-winner'
                : abortOrigin === 'caller' ? 'cancelled-by-caller' : 'completed'
            const projected = noOutput ? omitWaitOutput(result) : compact ? compactWaitResult(result) : result
            items[index] = { sessionId, disposition, result: projected }
          })())
          await Promise.allSettled(tasks)
          if (winner !== undefined) return { kind: 'ok', value: { sessionId: winner.sessionId, reason: winner.reason, items } }
          if (signal.aborted) return { kind: 'unavailable', code: 'CTL_INTERRUPTED', message: 'Wait interrupted.', value: { items } }
          if (items.every(item => item.result.kind === 'ok' && waitReason(item.result) === 'timeout')) {
            return { kind: 'ok', value: { reason: 'timeout', items } }
          }
          return { kind: 'unavailable', code: 'CTL_WAIT_ANY_FAILED', message: 'Some Session waits failed.', value: { items } }
        } finally {
          signal.removeEventListener('abort', onParentAbort)
        }
      }, true, signal)
    } catch (error) {
      if (!launched && signal.aborted) {
        output({
          kind: 'not-dispatched', code: 'CTL_INTERRUPTED', message: 'Interrupted before dispatch.',
          value: { items: [], admissionFailure: errorResult(error) },
        })
        return
      }
      throw error
    }
    output(result)
  })
session.command('resolve <id> <request-id>').description('Reconcile the original request acceptance without resending')
  .option('--max-messages <n>', 'Messages per history page', integer(1))
  .option('--page-limit <n>', 'Maximum history pages', integer(1))
  .action(async (id: string, requestId: string, opts: { maxMessages?: number; pageLimit?: number }) => {
    nonempty(id, 'Session id')
    nonempty(requestId, 'request id')
    await runCommand(async client => {
      return client.resolvePrompt(id, requestId, readOptions(opts))
    })
  })
async function promptContent(text: string | undefined, attachments: string[]): Promise<NativePromptPart[]> {
  if (text !== undefined) nonempty(text, 'prompt')
  return [
    ...(text === undefined ? [] : [{ type: 'text' as const, text }]),
    ...await readAttachments(attachments, signal),
  ]
}
async function sendPrompt(handle: NativeSession, content: NativePromptPart[], steer: boolean | undefined,
  lifetime: AbortSignal, onRequestId: (id: string) => void): Promise<NativePromptResult> {
  let requestId: string | undefined
  try {
    return await handle.prompt({
      content, mode: steer ? 'steer' : 'queue', signal: lifetime,
      onRequestId: value => { requestId = value; onRequestId(value) },
    })
  } catch (error) {
    if (requestId !== undefined) return { kind: 'unknown', code: codeOf(error) ?? 'CTL_PROMPT_OUTCOME_UNKNOWN', message: messageOf(error), requestId }
    throw error
  }
}
function reportRequestId(value: string): void {
  process.stderr.write('requestId: ' + value + ' (minted, not an acceptance ACK)\n')
}
session.command('send <id> [text]').description('Submit one prompt; report admission, never completion')
  .option('--parent <id>', parentOption)
  .addOption(new Option('--queue', 'Queue for the next turn (default)').conflicts('steer'))
  .addOption(new Option('--steer', 'Steer the active turn').conflicts('queue'))
  .option('--stdin', 'Read UTF-8 prompt text from stdin')
  .option('--attachment <json>', 'Repeatable ordered local file/image descriptor', collectAttachment, [])
  .action(async (id: string, argument: string | undefined, opts: { parent?: string; steer?: boolean; stdin?: boolean; attachment: string[] }) => {
    validateParent(id, opts.parent)
    if (opts.stdin && argument !== undefined) throw inputError('Text argument and --stdin are mutually exclusive')
    const text = opts.stdin ? await streamText(addAbortSignal(signal, process.stdin)) : argument
    const content = await promptContent(text, opts.attachment)
    if (content.length === 0) throw inputError('Supply text, --stdin or an attachment')
    if (opts.parent !== undefined && content.some(part => part.type === 'file')) throw inputError('Child prompts do not support file attachments')
    await runCommand(client => addressedOwned(client, id, opts.parent, true, handle => sendPrompt(handle, content, opts.steer, signal, reportRequestId)), !opts.stdin)
  })
session.command('interact <id> [text]').description('Hold one live Session; NDJSON input/output; close or EOF detaches without cancelling Host work')
  .option('--questions', 'Enable explicit live Question responses')
  .option('--approvals', 'Enable explicit once/reject Approval responses')
  .option('--system-prompt-file <path>', 'Hold a literal UTF-8 SystemPrompt append from a local file')
  .option('--mcp-servers-file <path>', 'Hold scoped MCP declarations from a local JSON file')
  .addOption(new Option('--queue', 'Queue the initial prompt (default)').conflicts('steer'))
  .addOption(new Option('--steer', 'Steer with the initial prompt').conflicts('queue'))
  .option('--attachment <json>', 'Repeatable ordered local file/image descriptor', collectAttachment, [])
  .action(async (id: string, argument: string | undefined, opts: { questions?: boolean; approvals?: boolean; queue?: boolean; steer?: boolean; attachment: string[] } & ContributionFiles) => {
    streaming = true
    nonempty(id, 'Session id')
    const scope = await readContributionOptions(opts, signal)
    scopedInteraction = scope !== undefined
    if (!opts.questions && !opts.approvals && !scope) throw inputError('Enable live callbacks and/or a scoped contribution')
    const content = await promptContent(argument, opts.attachment)
    if (content.length === 0 && (opts.queue || opts.steer)) throw inputError('Queue/steer requires an initial prompt')
    const owner = interaction(id, opts, signal, emitFrame)
    try {
      const result = await executeCommand(async (client, status) => {
        if (content.length !== 0) {
          const refused = await archiveAdmission(client, id, owner.signal)
          if (refused) return refused
        }
        return owned(client, id, async handle => {
          emitFrame({ type: 'ready', sessionId: id, identity: status.identity, generationId: status.generationId })
          const following = followSession(handle, owner.signal, emitFrame, owner.stop).catch(error => {
            const result = errorResult(error)
            owner.stop(result)
            return result
          })
          try {
            if (!owner.signal.aborted && content.length !== 0) {
              const receipt = await sendPrompt(handle, content, opts.steer, owner.signal, requestId => {
                reportRequestId(requestId)
                emitFrame({ type: 'request-id', requestId })
              })
              interactionReceipt = receipt
              emitFrame({ type: 'prompt-result', result: receipt })
              if (receipt.kind !== 'accepted') { owner.stop(receipt); return receipt }
            }
            return owner.result ?? await following
          } catch (error) {
            owner.stop(errorResult(error))
            throw error
          } finally {
            await following
          }
        }, owner.signal, scope)
      }, false, owner.signal, owner.callbacks)
      if (interactionReceipt && interactionReceipt.kind !== 'accepted') output(interactionReceipt)
      // An explicit unknown acquisition is not erased by concurrent local detach.
      else if (scope !== undefined && result.kind === 'unknown') output(result)
      else {
        output(owner.result ?? result)
      }
    } catch (error) {
      if (owner.result !== undefined) {
        output(owner.result)
        if (owner.result.kind !== 'ok') resultExit = errorExit(error)
      } else throw error
    } finally {
      owner.dispose()
    }
  })
session.command('follow <id>').description('Observe live Session changes as NDJSON until interrupted or terminal failure')
  .action(async (id: string) => {
    streaming = true
    nonempty(id, 'Session id')
    await runCommand(async client => owned(client, id, handle => followSession(handle, signal, emitFrame)))
  })

const liveInteraction = program.command('interaction').description('Query or answer observed-only live interactions across processes')
const waitMsOption = '--wait-ms <n>'
liveInteraction.command('list <session-id>')
  .description('Read an observed-only snapshot of pending live interactions for one Session')
  .option(waitMsOption, 'Wait up to this many milliseconds for an observed interaction', integer(0))
  .action(async (id: string, opts: { waitMs?: number }) => {
    nonempty(id, 'Session id')
    await runCommand(client => owned(client, id, async handle => {
      if (typeof handle.readPendingInteractions !== 'function') return unsupportedLiveInteraction()
      return handle.readPendingInteractions({ ...(opts.waitMs === undefined ? {} : { waitMs: opts.waitMs }), signal })
    }), true, { interactionMode: 'live-query' })
  })
liveInteraction.command('answer <ref-json> <answers-json>')
  .description('Answer one observed live Question by its opaque reference')
  .option(waitMsOption, 'Observe pending interactions before answering for up to this many milliseconds', integer(0), 5000)
  .action(async (rawRef: string, rawAnswer: string, opts: { waitMs: number }) => {
    const ref = interactionRef(rawRef, 'question')
    const answer = questionAnswer(rawAnswer)
    await runCommand(client => owned(client, ref.sessionId, async handle => {
      if (typeof handle.readPendingInteractions !== 'function' || typeof handle.answerQuestion !== 'function') return unsupportedLiveInteraction()
      const observed = await handle.readPendingInteractions({ waitMs: opts.waitMs, signal })
      if (observed.kind !== 'ok') return observed
      return handle.answerQuestion(ref, answer, { signal })
    }), true, { interactionMode: 'live-query', expectedScopeId: ref.scopeId, expectedInstanceId: ref.instanceId })
  })
liveInteraction.command('approve <ref-json> <decision>')
  .description('Respond to one observed live Approval by its opaque reference')
  .option(waitMsOption, 'Observe pending interactions before responding for up to this many milliseconds', integer(0), 5000)
  .action(async (rawRef: string, rawDecision: string, opts: { waitMs: number }) => {
    const ref = interactionRef(rawRef, 'approval')
    const decision = approvalDecision(rawDecision)
    await runCommand(client => owned(client, ref.sessionId, async handle => {
      if (typeof handle.readPendingInteractions !== 'function' || typeof handle.respondApproval !== 'function') return unsupportedLiveInteraction()
      const observed = await handle.readPendingInteractions({ waitMs: opts.waitMs, signal })
      if (observed.kind !== 'ok') return observed
      return handle.respondApproval(ref, decision, { signal })
    }), true, { interactionMode: 'live-query', expectedScopeId: ref.scopeId, expectedInstanceId: ref.instanceId })
  })

const commands = program.command('command').description('Discover or execute an explicit Host command')
commands.command('list <id>').description('Read the owned Session command catalog')
  .action(async (id: string) => {
    nonempty(id, 'Session id')
    await runCommand(client => owned(client, id, handle => {
      return invoke(client, () => handle.commands())
    }))
  })
commands.command('run <id> <line>').description('Execute one complete literal Host slash command')
  .option('--attachment <json>', 'Repeatable ordered local file/image descriptor', collectAttachment, [])
  .action(async (id: string, line: string, opts: { attachment: string[] }) => {
    nonempty(id, 'Session id')
    if (!line.startsWith('/')) throw inputError('Supply a complete slash command line')
    const attachments = await readAttachments(opts.attachment, signal)
    await runCommand(client => ownedWrite(client, id, handle => {
      return handle.command({ line, attachments, signal })
    }))
  })
program.command('skill').description('Inspect official human-invocable skills')
  .command('list <id>').description('Read skill descriptors; invoke skills with literal Session prompts')
  .action(async (id: string) => {
    nonempty(id, 'Session id')
    await runCommand(client => owned(client, id, handle => {
      return invoke(client, () => handle.skills())
    }))
  })

const file = program.command('file').description('Inspect or read Host workspace files')
file.command('read <id> <path>').description('Read one Host byte range as base64 JSON (API 2: absolute Host path, or relative to --base-file)')
  .option('--host-id <id>', 'Non-local execution Host id (Native API 2; omit for local Host)')
  .option('--base-file <path>', 'Explicit absolute Host base file; a relative path resolves from its directory')
  .option('--offset <n>', 'Byte offset', integer(0))
  .option('--length <n>', 'Byte length', integer(0))
  .action(async (id: string, path: string, opts: { hostId?: string; baseFile?: string; offset?: number; length?: number }) => {
    nonempty(id, 'Session id'); nonempty(path, 'Host path')
    if (opts.hostId !== undefined) nonempty(opts.hostId, 'Host id')
    if (opts.baseFile !== undefined) nonempty(opts.baseFile, 'Host base file')
    await runCommand(async (client, _status, discovery) => {
      if (opts.hostId !== undefined && discovery.apiVersion < 2) {
        return {
          kind: 'unsupported',
          code: 'CTL_SDK_CAPABILITY',
          message: 'Installed Native Client API 1 does not support --host-id; Native API 2 is required.',
        }
      }
      const result = await client.readFile(id, {
        path,
        ...(opts.hostId === undefined ? {} : { hostId: opts.hostId }),
        ...(opts.baseFile === undefined ? {} : { baseFile: opts.baseFile }),
        ...(opts.offset === undefined && opts.length === undefined ? {} : {
          range: {
            ...(opts.offset === undefined ? {} : { offset: opts.offset }),
            ...(opts.length === undefined ? {} : { length: opts.length }),
          },
        }),
        signal,
      })
      if (result.kind !== 'ok') return result
      return { kind: 'ok', value: { ...result.value, data: Buffer.from(result.value.data).toString('base64'), encoding: 'base64' } }
    })
  })
file.command('list <id> <path>').description('List direct children of one Host workspace directory (API 2: absolute Host path)')
  .option('--host-id <id>', 'Non-local execution Host id (Native API 2; omit for local Host)')
  .action(async (id: string, path: string, opts: { hostId?: string }) => {
    nonempty(id, 'Session id'); nonempty(path, 'Host path')
    if (opts.hostId !== undefined) nonempty(opts.hostId, 'Host id')
    await runCommand(async (client, _status, discovery) => {
      if (typeof client.listFiles !== 'function') return unsupportedCapability('listFiles')
      if (opts.hostId !== undefined && discovery.apiVersion < 2) {
        return {
          kind: 'unsupported',
          code: 'CTL_SDK_CAPABILITY',
          message: 'Installed Native Client API 1 does not support --host-id; Native API 2 is required.',
        }
      }
      return client.listFiles(id, { path, ...(opts.hostId === undefined ? {} : { hostId: opts.hostId }), signal })
    })
  })
program.command('attachment').description('Read a complete official stored image reference')
  .command('read <id> <ref-json>').description('Read an image authorized by the Host as base64 JSON')
  .action(async (id: string, raw: string) => {
    nonempty(id, 'Session id')
    const ref = imageRef(raw)
    await runCommand(async client => {
      const result = await client.readAttachment(id, ref, { signal })
      if (result.kind !== 'ok') return result
      return { kind: 'ok', value: { ...result.value, data: Buffer.from(result.value.data).toString('base64'), encoding: 'base64' } }
    })
  })

function settingsProjection(value: NativeSubagentModelSettings): Omit<NativeSubagentModelSettings, 'expected'> {
  const { expected: _expected, ...projection } = value
  return projection
}
const models = subagent.command('models').description('Inspect or update the two-field subagent model-selection setting')
models.command('get').description('Read effective/inherited settings without the opaque writer capture')
  .action(async () => runCommand(async client => {
    const result = await client.readSubagentModelSettings({ signal })
    return result.kind === 'ok' ? { kind: 'ok', value: settingsProjection(result.value) } : result
  }))
models.command('set').description('Write both settings fields against one same-root original read')
  .requiredOption('--enabled <boolean>', 'true or false')
  .requiredOption('--allowed-models <json>', 'Ordered JSON array of provider/model routes')
  .action(async (opts: { enabled: string; allowedModels: string }) => {
    if (opts.enabled !== 'true' && opts.enabled !== 'false') throw inputError('--enabled must be true or false')
    const enabled = opts.enabled === 'true'
    const routes = jsonInput(opts.allowedModels, 'allowed models')
    if (!Array.isArray(routes) || routes.some(route => typeof route !== 'object' || route === null || Array.isArray(route)
      || typeof route.provider !== 'string' || !route.provider || typeof route.model !== 'string' || !route.model
      || Object.keys(route).some(key => key !== 'provider' && key !== 'model'))) throw inputError('Allowed models must be an array of provider/model objects')
    const allowedModels: NativeSubagentAllowedModelRoute[] = routes
    if (enabled && allowedModels.length === 0) throw inputError('Enabled selection requires at least one allowed model')
    await runCommand(async client => {
      const read = await client.readSubagentModelSettings({ signal })
      if (read.kind !== 'ok') return read
      return invoke(client, async () => {
        const result = await client.setSubagentModelSettings({ expected: read.value.expected, enabled, allowedModels })
        return result.kind === 'confirmed' ? { kind: 'confirmed', value: settingsProjection(result.value) } : result
      })
    })
  })

let delegatedExit: number | undefined
process.on('SIGINT', onInterrupt)
process.on('SIGTERM', onTerminate)
process.stdout.on('error', onOutputError)
try {
  const route = delegationRoute(program, process.argv.slice(2))
  if (route === undefined) {
    await program.parseAsync(process.argv)
  } else {
    if (route.entry === 'acp' && route.args[0] === 'stdio') rawDelegation = 'acp-stdio'
    else if (!route.implicit || interactive(false)) rawDelegation = 'other'
    const parsed = program.parseOptions(route.prefix)
    if (parsed.unknown.length || parsed.operands.length) throw inputError('Invalid global options')
    const options = program.opts<GlobalOptions>()
    if (options.host !== undefined && route.entry === 'plugin') {
      throw inputError('--host is not valid with plugin; choose the Profile with --profile.')
    }
    if (options.json) throw inputError('Official commands preserve upstream output; omit the CTL --json option.')
    const canSelect = interactive(false) && rawDelegation !== 'acp-stdio'
    if (route.implicit && !canSelect) {
      program.outputHelp({ error: true })
      throw inputError('No interactive terminal. Specify a command or use --help.')
    }
    const loaded = loadConfig(options)
    let target: HostTarget | undefined
    if (route.entry !== 'plugin') {
      target = resolveHostTarget(loaded)
      if (route.entry !== 'tui' && target.kind === 'remote') {
        throw inputError('Remote Host management is not supported; use --host local to manage the local Host.')
      }
    }
    const config = await selectProfile(loaded, canSelect, controller.signal)
    let runtime: Runtime | undefined
    let managedOverlayPath: string | undefined
    if (route.entry === 'tui' && target?.kind === 'local' && options.fast !== false && interactive(Boolean(options.json))) {
      if (controller.signal.aborted) throw inputError('Interrupted before official command dispatch.')
      const located = locateRuntime(config)
      const prepared = await prepareFastTuiLaunch({ route, config, target, runtime: located })
      if (controller.signal.aborted) throw inputError('Interrupted before official command dispatch.')
      runtime = prepared.runtime
      if (prepared.kind === 'fast') managedOverlayPath = prepared.overlayPath
    }
    delegatedExit = await delegate(
      config,
      delegationArguments(route, config.profile, target ?? { kind: 'local' }, managedOverlayPath),
      controller.signal,
      runtime,
    )
  }
} catch (error) {
  if (error instanceof CommanderError) {
    resultExit = error.exitCode === 0 ? 0 : 2
    if (resultExit !== 0 && (program.opts<GlobalOptions>().json || !process.stdout.isTTY || rawDelegation)) {
      output(errorResult(error))
      resultExit = 2
    } else if (resultExit !== 0) {
      process.stderr.write(error.message + '\n')
    }
  } else {
    const result = errorResult(error)
    output(result)
    resultExit = errorExit(error)
  }
} finally {
  if (delegatedExit === undefined && !outputFailure) await new Promise<void>(resolve => process.stdout.write('', () => resolve()))
  process.off('SIGINT', onInterrupt)
  process.off('SIGTERM', onTerminate)
  process.stdout.off('error', onOutputError)
}
if (outputFailure) {
  process.stderr.write('Output failed: ' + outputFailure.message + '\n')
  // A failed local output channel cannot revoke an authoritative receipt.
  if (interactionReceipt !== undefined || isWriteReceipt(finalResult)) {
    process.stderr.write(JSON.stringify(interactionReceipt ?? finalResult) + '\n')
    if (interactionReceipt !== undefined && resultExit === 0) resultExit = 4
  } else if (resultExit === 0) {
    resultExit = 4
  }
}
process.exitCode = delegatedExit ?? (resultExit === 3 ? 3 : interrupted ?? (cleanupFailed && resultExit === 0 ? 4 : resultExit))
