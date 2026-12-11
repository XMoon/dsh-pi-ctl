import { randomUUID } from 'node:crypto'
import { createInterface } from 'node:readline'
import type { NativeApprovalOutcome, NativeApprovalRequest, NativeAttachOptions, NativeQuestionAnswer, NativeQuestionRequest } from '@xmoon76/dsh-pi-tui/native-client'
import type { Result } from './output.js'

type CallbackOptions = Pick<NativeAttachOptions, 'onQuestion' | 'onApproval'>
type Input = Record<string, unknown>
type Offer = { supply(input: Input): boolean; release(): void }

function record(value: unknown): value is Input {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function onlyKeys(value: Input, keys: readonly string[]): boolean {
  return Object.keys(value).every(key => keys.includes(key))
}

function questionAnswer(input: Input, request: NativeQuestionRequest): NativeQuestionAnswer | undefined {
  if (input.type !== 'question-answer' || !onlyKeys(input, ['type', 'deliveryId', 'answers']) || !Array.isArray(input.answers)) return
  const answers: NativeQuestionAnswer['answers'][number][] = []
  const seen = new Set<string>()
  for (const answer of input.answers) {
    if (!record(answer) || !onlyKeys(answer, ['id', 'selected', 'custom'])
      || typeof answer.id !== 'string' || seen.has(answer.id)
      || !Array.isArray(answer.selected) || !answer.selected.every((value: unknown) => typeof value === 'string')
      || (answer.custom !== undefined && typeof answer.custom !== 'string')) return
    const item = request.questions.find(question => question.id === answer.id)
    if (!item) return
    const selected: string[] = answer.selected
    if ((!item.multiSelect && selected.length > 1) || selected.some(label => !item.options?.some(option => option.label === label))) return
    if (item.intent?.kind === 'approval') {
      if (answer.custom !== undefined || selected.length !== 1
        || (selected[0] !== item.intent.approve && selected[0] !== item.intent.reject)
        || selected[0] === item.intent.always) return
    }
    if (item.intent?.kind === 'plan-review') {
      // Official Plan mode treats custom feedback as a decline, not approval.
      if (answer.custom === undefined ? selected.length !== 1
        : selected.includes(item.intent.approve) || !answer.custom.trim()) return
    }
    seen.add(answer.id)
    answers.push({ id: answer.id, selected, ...(answer.custom === undefined ? {} : { custom: answer.custom }) })
  }
  if (request.questions.some(item => item.intent !== undefined && !seen.has(item.id))) return
  return { answers }
}

function approvalAnswer(input: Input): NativeApprovalOutcome | undefined {
  if (input.type === 'approval-response' && onlyKeys(input, ['type', 'deliveryId', 'outcome'])
    && (input.outcome === 'allowed-once' || input.outcome === 'rejected')) return input.outcome
}

// Owns only this process's live deliveries and stdin. SDK signals, not a local
// timestamp or callId, determine when a callback loses its authority.
export function interaction(sessionId: string, enabled: { questions?: boolean; approvals?: boolean }, parent: AbortSignal, emit: (frame: object) => void) {
  const controller = new AbortController()
  const signal = controller.signal
  const pending = new Map<string, Offer>()
  let terminal: Result | undefined
  const input = createInterface({ input: process.stdin, terminal: false, crlfDelay: Infinity })
  const end = (reason: string): Result => ({ kind: 'ok', value: { reason } })
  const stop = (result: Result): void => {
    if (terminal !== undefined) return
    terminal = result
    controller.abort()
    input.close()
  }
  const interrupt = () => stop(end('interrupted'))
  const eof = () => stop(end('eof'))
  const inputFailure = () => stop({ kind: 'unavailable', code: 'CTL_INTERACTION_INPUT_FAILED', message: 'Interaction input failed.' })
  input.on('close', eof)
  input.on('error', inputFailure)
  parent.addEventListener('abort', interrupt, { once: true })
  if (parent.aborted) interrupt()

  function offer<T>(kind: 'question' | 'approval', request: NativeQuestionRequest | NativeApprovalRequest, answer: (input: Input) => T | undefined): Promise<T> {
    const { signal: authority, ...dto } = request
    if (request.sessionId !== sessionId || authority === undefined) {
      stop({ kind: 'unavailable', code: 'CTL_INTERACTION_AUTHORITY', message: 'Interaction delivery has no valid target or lifetime.' })
      // Do not publish a synthetic business error to a still-live invocation.
      // Closing our root revokes the SDK attempt, including a malformed offer.
      return new Promise<T>(() => {})
    }
    if (authority.aborted) return Promise.reject(authority.reason)
    const deliveryId = randomUUID()
    const published = !signal.aborted
    return new Promise<T>((resolve, reject) => {
      const remove = () => {
        pending.delete(deliveryId)
        authority.removeEventListener('abort', revoke)
      }
      const revoke = () => {
        remove()
        reject(authority.reason)
        if (published) emit({ type: 'revoked', deliveryId, sessionId })
      }
      pending.set(deliveryId, {
        supply(value) {
          if (signal.aborted || authority.aborted) return false
          const response = answer(value)
          if (response === undefined) return false
          remove()
          resolve(response)
          emit({ type: 'answer-supplied', deliveryId, sessionId })
          return true
        },
        // Even if SDK cleanup fails, do not send a synthetic rejection.
        release: remove,
      })
      authority.addEventListener('abort', revoke, { once: true })
      if (published) emit({ type: 'delivery', deliveryId, kind, ...dto })
    })
  }
  const callbacks: CallbackOptions = {
    ...(enabled.questions ? { onQuestion: (request: NativeQuestionRequest) => offer('question', request, value => questionAnswer(value, request)) } : {}),
    ...(enabled.approvals ? { onApproval: (request: NativeApprovalRequest) => offer('approval', request, approvalAnswer) } : {}),
  }
  input.on('line', line => {
    if (signal.aborted) return
    let value: unknown
    try { value = JSON.parse(line) } catch { /* untrusted input, report a fixed error */ }
    if (record(value)) {
      if (value.type === 'close' && onlyKeys(value, ['type'])) { stop(end('closed')); return }
      if ((value.type === 'question-answer' || value.type === 'approval-response') && typeof value.deliveryId === 'string' && value.deliveryId !== '') {
        const current = pending.get(value.deliveryId)
        if (current?.supply(value)) return
        emit({ type: 'answer-refused', deliveryId: value.deliveryId, code: current ? 'CTL_INVALID_ANSWER' : 'CTL_DELIVERY_UNAVAILABLE' })
        return
      }
    }
    emit({ type: 'input-error', code: 'CTL_INVALID_INTERACTION_INPUT', message: 'Expected a question-answer, approval-response or close object.' })
  })
  return {
    signal, callbacks, stop,
    get result() { return terminal },
    dispose() {
      parent.removeEventListener('abort', interrupt)
      input.close()
      // readline.close() alone can leave the Node stdin pipe referenced.
      // This command exclusively owns stdin for its entire lifetime.
      process.stdin.destroy()
      for (const offer of pending.values()) offer.release()
    },
  }
}
