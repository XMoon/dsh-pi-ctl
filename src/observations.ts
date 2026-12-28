import type { NativeReadResult } from '@xmoon76/dsh-pi-tui/native-client'
import type { NativeRoot } from './client.js'
import type { Result } from './output.js'

// One first sample, or a series of whole-set snapshots. No local roster/cache.
export function observeSnapshots<T>(
  subscribe: (listener: (result: NativeReadResult<T>) => void) => () => void,
  signal: AbortSignal,
): Promise<NativeReadResult<T>>
export function observeSnapshots<T>(
  subscribe: (listener: (result: NativeReadResult<T>) => void) => () => void,
  signal: AbortSignal,
  emit: ((frame: object) => void) | undefined,
): Promise<Result>
export async function observeSnapshots<T>(
  subscribe: (listener: (result: NativeReadResult<T>) => void) => () => void,
  signal: AbortSignal,
  emit?: (frame: object) => void,
): Promise<Result> {
  const interrupted = (): Result => emit
    ? { kind: 'ok', value: { reason: 'interrupted' } }
    : { kind: 'unavailable', code: 'CTL_INTERRUPTED', message: 'Observation interrupted.' }
  if (signal.aborted) return interrupted()
  const terminal = Promise.withResolvers<Result>()
  let finished = false
  const finish = (result: Result) => {
    if (finished) return
    finished = true
    terminal.resolve(result)
  }
  const abort = () => finish(interrupted())
  signal.addEventListener('abort', abort, { once: true })
  let unsubscribe: (() => void) | undefined
  try {
    unsubscribe = subscribe(result => {
      if (finished) return
      if (result.kind !== 'ok' || !emit) finish(result)
      else emit({ type: 'snapshot', value: result.value })
    })
    return await terminal.promise
  } finally {
    signal.removeEventListener('abort', abort)
    unsubscribe?.()
  }
}

export async function observeJob(
  client: NativeRoot,
  sessionId: string,
  jobId: string,
  from: number | undefined,
  retainedOnly: boolean,
  signal: AbortSignal,
  emit: (frame: object) => void,
): Promise<Result> {
  let target: number | undefined
  for await (const result of client.followJob(sessionId, jobId, { from, signal })) {
    if (result.kind !== 'ok') return result
    const frame = result.value
    emit(frame)
    if (frame.type === 'status') return { kind: 'ok', value: { reason: 'terminal-status' } }
    if (retainedOnly) {
      if (frame.type === 'opened') {
        target = frame.job.output.total
        if (frame.from >= target) return { kind: 'ok', value: { reason: 'retained-output' } }
      } else if (target !== undefined && frame.next >= target) {
        // Return the entire authoritative frame, not a fabricated byte cut.
        return { kind: 'ok', value: { reason: 'retained-output' } }
      }
    }
  }
  return { kind: 'unavailable', code: 'CTL_JOB_FOLLOW_INCOMPLETE', message: 'Job observation ended without its required frame.' }
}
