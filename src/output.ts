import { codeOf, messageOf, CliError } from './errors.js'

export type Result = {
  readonly kind: string
  readonly code?: string
  readonly message?: string
  readonly value?: unknown
  readonly requestId?: string
  readonly result?: { readonly kind: string }
  readonly workspace?: unknown
  readonly phase?: string
  readonly sessionId?: string
  readonly creation?: { readonly kind: string }
}

export function isWriteReceipt(result: Result | undefined): boolean {
  return result !== undefined && (result.workspace !== undefined
    || (result.phase === 'rename' && result.creation?.kind === 'committed')
    || [
      'accepted', 'committed', 'confirmed', 'completed', 'published-with-error',
      'accepted-unverified', 'acknowledged-unconfirmed', 'unknown',
    ].includes(result.kind))
}

export function exitFor(result: Result): number {
  switch (result.kind) {
    case 'ok': {
      if (typeof result.value === 'object' && result.value !== null && 'reason' in result.value) {
        if (result.value.reason === 'timeout') return 5
        if (result.value.reason === 'input-required') return 6
      }
      if (typeof result.value === 'object' && result.value !== null && 'transport' in result.value && result.value.transport !== 'connected') return 4
      return 0
    }
    case 'accepted': case 'committed': case 'confirmed': case 'acknowledged-unconfirmed': return 0
    case 'completed': return result.result?.kind === 'success' ? 0 : 1
    case 'unknown': case 'accepted-unverified': case 'published-with-error': return 3
    case 'rejected': case 'not-dispatched': case 'not-observed': case 'revoked': return 1
    case 'unavailable': case 'unsupported': case 'stale': case 'closed': return 4
    default: return 1
  }
}

export function errorResult(error: unknown): Result {
  const code = codeOf(error) ?? 'CTL_FAILED'
  return { kind: error instanceof CliError && code === 'CTL_SDK_CAPABILITY' ? 'unsupported' : 'error', code, message: messageOf(error) }
}

export function errorExit(error: unknown): number {
  if (error instanceof CliError) return error.exitCode
  if (codeOf(error) === 'NATIVE_CLIENT_INVALID_INPUT') return 2
  return 4
}

export function terminalText(value: string): string {
  return value.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g,
    char => '\\u' + char.charCodeAt(0).toString(16).padStart(4, '0'))
}

const labels: Record<string, string> = {
  sessionId: 'Session ID', workspaceId: 'Workspace ID', requestId: 'Request ID',
  cwd: 'Working directory', dshHome: 'DSH home', dshVersion: 'DSH version',
  nodeVersion: 'Node.js version', sdkVersion: 'PiTUI version',
  apiVersion: 'Native API version', nativeCompatibility: 'Native compatibility',
  agentAvailable: 'Agent available', recommendedDsh: 'Recommended DSH',
  upgradeDshRecommended: 'DSH upgrade recommended', dsh_home: 'DSH home',
  dsh_anchor: 'DSH runtime anchor', configPath: 'Config file',
}
const label = (key: string): string => terminalText(Object.hasOwn(labels, key) ? labels[key]! : key.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/^./, c => c.toUpperCase()))
const scalar = (value: unknown): string => value === null ? 'null' : value === true ? 'yes' : value === false ? 'no' :
  typeof value === 'string' ? terminalText(value) : String(value)

// A plain indented presentation of the actual result, not another projection
// of Host state. Keep IDs, partial results and all receipt fields visible.
function humanLines(value: unknown, indent = ''): string[] {
  if (Array.isArray(value)) {
    if (!value.length) return [indent + '(none)']
    return value.flatMap(item => {
      if (item === null || typeof item !== 'object') return [indent + '- ' + scalar(item)]
      const lines = humanLines(item, indent + '  ')
      return [indent + '- ' + lines[0]!.slice(indent.length + 2), ...lines.slice(1)]
    })
  }
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value)
    if (entries.length === 0) return [indent + '(no fields)']
    // Put the recognizable Session title/ID first without omitting other facts.
    if (Object.hasOwn(value, 'sessionId')) {
      const rank = (key: string) => key === 'title' ? 0 : key === 'sessionId' ? 1 : 2
      entries.sort(([a], [b]) => rank(a) - rank(b))
    }
    return entries.flatMap(([key, item]) => item !== null && typeof item === 'object'
      ? [indent + label(key) + ':', ...humanLines(item, indent + '  ')]
      : [indent + label(key) + ': ' + scalar(item)])
  }
  return [indent + scalar(value)]
}

export function formatResult(result: Result, json: boolean): string {
  if (json) return JSON.stringify(result) + '\n'
  const { kind, ...fields } = result
  const note = kind === 'accepted' ? ' (acceptance only)'
    : kind === 'acknowledged-unconfirmed' ? ' (Host acknowledged; not a winner guarantee)' : ''
  const lines = [`Result: ${terminalText(kind)}${note}`]
  if (Object.keys(fields).length) lines.push(...humanLines(fields))
  return lines.join('\n') + '\n'
}
