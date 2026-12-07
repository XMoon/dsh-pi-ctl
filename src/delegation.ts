import type { Command } from 'commander'
import type { SelectedConfig } from './config.js'
import { locateRuntime } from './discovery.js'
import { CliError, inputError } from './errors.js'

export interface Delegation {
  prefix: string[]
  entry: 'tui' | 'daemon' | 'web' | 'acp' | 'plugin'
  args: string[]
  implicit: boolean
}

export function delegationArguments(route: Delegation, profile: string): string[] {
  if (route.entry === 'plugin') return ['plugin', '--profile', profile, '--', ...route.args]
  return ['--profile', profile, ...(route.entry === 'tui' ? [] : [route.entry]), ...route.args]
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
  if (['-c', '--continue', '--session', '--preset'].includes(first.split('=', 1)[0]!)) {
    return { prefix, entry: 'tui', args: rest, implicit: false }
  }
}

export function officialInvocation(config: SelectedConfig, args: string[]) {
  const runtime = locateRuntime(config)
  const env = { ...process.env, ...(config.dshHome === undefined ? {} : { DSH_HOME: config.dshHome }) }
  return config.dshAnchor === undefined
    ? { file: runtime.launcher, args, env }
    : { file: process.execPath, args: [runtime.launcher, ...args], env }
}

export async function delegate(config: SelectedConfig, args: string[], signal: AbortSignal): Promise<never> {
  const invocation = officialInvocation(config, args)
  // Finish local onboarding diagnostics before replacing the process.
  await new Promise<void>((resolve, reject) => process.stderr.write('', error => error ? reject(error) : resolve()))
  if (signal.aborted) throw inputError('Interrupted before official command dispatch.')
  if (process.execve === undefined) throw new CliError('CTL_EXECVE_UNAVAILABLE', 'Official delegation requires process.execve on supported Linux or macOS Node.')
  return process.execve(invocation.file, [invocation.file, ...invocation.args], invocation.env)
}
