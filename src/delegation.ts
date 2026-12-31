import { spawn } from 'node:child_process'
import { dirname, join } from 'node:path'
import type { Command } from 'commander'
import type { HostTarget, SelectedConfig } from './config.js'
import { locateRuntime, windowsNode, type Runtime } from './discovery.js'
import { CliError, inputError } from './errors.js'

export interface Delegation {
  prefix: string[]
  entry: 'tui' | 'daemon' | 'web' | 'acp' | 'plugin'
  args: string[]
  implicit: boolean
}

export const tuiShortcuts = ['-c', '--continue', '--session', '--preset']

export function delegationArguments(
  route: Delegation,
  profile: string,
  target: HostTarget = { kind: 'local' },
  managedOverlayPath?: string,
): string[] {
  if (route.entry === 'plugin') return ['plugin', '--profile', profile, '--', ...route.args]
  const entryArgs = route.entry === 'tui'
    ? target.kind === 'remote' ? ['remote', target.baseUrl] : []
    : [route.entry]
  const managedOverlayArgs = route.entry === 'tui' && target.kind === 'local' && managedOverlayPath !== undefined
    ? ['--patch', managedOverlayPath]
    : []
  return ['--profile', profile, ...managedOverlayArgs, ...entryArgs, ...route.args]
}

// Find the ownership boundary, not the upstream grammar. Commander still
// parses the CTL prefix and the entire existing Native command tree.
export function delegationRoute(program: Command, argv: string[]): Delegation | undefined {
  let i = 0
  while (i < argv.length) {
    const token = argv[i]!
    const flag = token.split('=', 1)[0]
    if (['-h', '--help', '-V', '--version'].includes(flag!)) return undefined
    const option = program.options.find(option => option.long === flag || option.short === flag)
    if (option === undefined) break
    i += option.required && !token.includes('=') ? 2 : 1
  }
  const prefix = argv.slice(0, i)
  const rest = argv.slice(i)
  if (rest.length === 0) return { prefix, entry: 'tui', args: [], implicit: true }
  const first = rest[0]!
  if (first === 'tui') return { prefix, entry: 'tui', args: rest.slice(1), implicit: false }
  if (first === 'daemon' || first === 'web' || first === 'acp' || first === 'plugin') {
    return { prefix, entry: first, args: rest.slice(1), implicit: false }
  }
  if (tuiShortcuts.includes(first.split('=', 1)[0]!)) {
    return { prefix, entry: 'tui', args: rest, implicit: false }
  }
}

export function officialInvocation(config: SelectedConfig, args: string[], runtime = locateRuntime(config)) {
  const env: NodeJS.ProcessEnv = { ...process.env, ...(config.dshHome === undefined ? {} : { DSH_HOME: config.dshHome }) }
  // Windows always runs the verified package entry with its selected Node;
  // never execute a PATH launcher or batch wrapper directly.
  if (runtime.windows) {
    const node = windowsNode(runtime.windows)
    if (runtime.windows.aube) {
      const modules = dirname(dirname(runtime.windows.wrapper))
      env.NODE_PATH = modules + ';' + join(modules, '.mise', 'node_modules')
    }
    if (!node.sibling && env.PATHEXT) env.PATHEXT = env.PATHEXT.replace(/;\.JS;/gi, ';')
    return { file: node.file, args: [runtime.entry, ...args], env }
  }
  return config.dshAnchor === undefined
    ? { file: runtime.launcher, args, env }
    : { file: process.execPath, args: [runtime.launcher, ...args], env }
}

export async function delegate(
  config: SelectedConfig,
  args: string[],
  signal: AbortSignal,
  runtime: Runtime = locateRuntime(config),
): Promise<number> {
  const invocation = officialInvocation(config, args, runtime)
  // Finish local onboarding diagnostics before replacing the process.
  await new Promise<void>((resolve, reject) => process.stderr.write('', error => error ? reject(error) : resolve()))
  if (signal.aborted) throw inputError('Interrupted before official command dispatch.')
  if (process.platform === 'win32') {
    // The console already delivers Ctrl+C to the attached child. Keep the
    // parent alive until the official exit, without forwarding or killing.
    return new Promise<number>((resolve, reject) => {
      const child = spawn(invocation.file, invocation.args, { env: invocation.env, stdio: 'inherit', shell: false })
      child.once('error', reject)
      child.once('close', (code, exitSignal) => {
        if (code !== null) resolve(code)
        else reject(new CliError('CTL_DELEGATION_FAILED', 'Official command exited without a numeric status: ' + exitSignal))
      })
    })
  }
  if (process.execve === undefined) throw new CliError('CTL_EXECVE_UNAVAILABLE', 'Official delegation requires process.execve on supported Linux or macOS Node.')
  return process.execve(invocation.file, [invocation.file, ...invocation.args], invocation.env)
}
