import { codeOf, messageOf, CliError } from './errors.js'

export type Result = {
  readonly kind: string
  readonly code?: string
  readonly message?: string
  readonly value?: unknown
  readonly requestId?: string
  readonly result?: { readonly kind: string }
  readonly workspace?: unknown
}

export function isWriteReceipt(result: Result | undefined): boolean {
  return result !== undefined && (result.workspace !== undefined || [
    'accepted', 'committed', 'confirmed', 'completed', 'published-with-error',
    'accepted-unverified', 'unknown',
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
    case 'accepted': case 'committed': case 'confirmed': return 0
    case 'completed': return result.result?.kind === 'success' ? 0 : 1
    case 'unknown': case 'accepted-unverified': case 'published-with-error': return 3
    case 'rejected': case 'not-dispatched': return 1
    case 'unavailable': case 'unsupported': case 'stale': case 'closed': return 4
    default: return 1
  }
}

export function errorResult(error: unknown): Result {
  return { kind: 'error', code: codeOf(error) ?? 'CTL_FAILED', message: messageOf(error) }
}

export function errorExit(error: unknown): number {
  if (error instanceof CliError) return error.exitCode
  if (codeOf(error) === 'NATIVE_CLIENT_INVALID_INPUT') return 2
  return 4
}

export function formatResult(result: Result, json: boolean): string {
  if (json) return JSON.stringify(result) + '\n'
  if (result.kind === 'accepted' && result.requestId !== undefined) return `accepted ${result.requestId} (acceptance only)\n`
  return JSON.stringify(result, null, 2) + '\n'
}
