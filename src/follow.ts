import type { NativeSession, NativeSessionView } from '@xmoon76/dsh-pi-tui/native-client'
import { requireMethod } from './client.js'
import { errorResult, type Result } from './output.js'

function frameOf(view: NativeSessionView): object {
  const { kind, ...delta } = view.window.change
  return {
    type: kind,
    sessionId: view.sessionId,
    revision: view.window.revision,
    hasMore: view.window.hasMore,
    snapshot: view.snapshot,
    ...(kind === 'baseline' ? { entries: view.window.entries } : delta),
  }
}

export async function followSession(session: NativeSession, signal: AbortSignal, emit: (frame: object) => void, onTerminal?: (result: Result) => void): Promise<Result> {
  requireMethod(session, 'subscribe')
  const interrupted = (): Result => ({ kind: 'ok', value: { reason: 'interrupted' } })
  if (signal.aborted) return interrupted()
  const terminal = Promise.withResolvers<Result>()
  let finished = false
  const finish = (result: Result) => {
    if (finished) return
    finished = true
    terminal.resolve(result)
    onTerminal?.(result)
  }
  const abort = () => finish(interrupted())
  signal.addEventListener('abort', abort, { once: true })
  let unsubscribe: (() => void) | undefined
  try {
    // subscribe can synchronously publish its first frame or terminal failure.
    // The latch does not depend on unsubscribe having been assigned yet.
    unsubscribe = session.subscribe(result => {
      if (finished) return
      if (result.kind !== 'ok') { finish(result); return }
      try {
        emit(frameOf(result.value))
        const snapshot = result.value.snapshot
        if (snapshot.openState === 'error') {
          finish({ kind: 'unavailable', code: snapshot.openError?.code ?? 'CTL_SESSION_STREAM_ERROR', message: snapshot.openError?.message ?? 'Session stream failed.' })
        } else if (snapshot.removed) {
          finish({ kind: 'rejected', code: 'CTL_SESSION_REMOVED', message: 'Session was removed.' })
        }
      } catch (error) { finish(errorResult(error)) }
    })
    return await terminal.promise
  } catch (error) {
    onTerminal?.(errorResult(error))
    throw error
  } finally {
    signal.removeEventListener('abort', abort)
    unsubscribe?.()
  }
}
