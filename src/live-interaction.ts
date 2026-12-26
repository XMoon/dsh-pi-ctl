import type { NativeInteractionRef, NativeLiveApprovalDecision, NativeQuestionAnswer } from '@xmoon76/dsh-pi-tui/native-client'
import { inputError } from './errors.js'

type Input = Record<string, unknown>

function record(value: unknown): value is Input {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function onlyKeys(value: Input, keys: readonly string[]): boolean {
  return Object.keys(value).every(key => keys.includes(key))
}

function objectInput(raw: string, label: string): Input {
  let value: unknown
  try { value = JSON.parse(raw) } catch { throw inputError(label + ' must be valid JSON') }
  if (!record(value)) throw inputError(label + ' must be a JSON object')
  return value
}

function requiredString(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.trim() === '') throw inputError(label + ' must be a non-empty string')
  return value
}

// Copies only the public opaque reference fields; it never guesses an ID or
// invents optional fields.
export function interactionRef(raw: string, kind: NativeInteractionRef['kind']): NativeInteractionRef {
  const value = objectInput(raw, 'Interaction reference')
  if (!onlyKeys(value, ['scopeId', 'instanceId', 'sessionId', 'kind', 'eventId', 'callId'])) {
    throw inputError('Interaction reference contains an unsupported field')
  }
  if (value.kind !== kind) throw inputError(`Interaction reference kind must be ${kind}`)
  const scopeId = requiredString(value.scopeId, 'Interaction reference scopeId')
  const instanceId = requiredString(value.instanceId, 'Interaction reference instanceId')
  const sessionId = requiredString(value.sessionId, 'Interaction reference sessionId')
  const eventId = requiredString(value.eventId, 'Interaction reference eventId')
  const callId = value.callId
  if (callId !== undefined && typeof callId !== 'string') throw inputError('Interaction reference callId must be a string')
  return { scopeId, instanceId, sessionId, kind, eventId, ...(callId === undefined ? {} : { callId }) }
}

export function approvalDecision(value: string): NativeLiveApprovalDecision {
  if (value !== 'allowed-once' && value !== 'rejected') {
    throw inputError("Approval decision must be 'allowed-once' or 'rejected'")
  }
  return value
}

export function questionAnswer(raw: string): NativeQuestionAnswer {
  const value = objectInput(raw, 'Question answer')
  if (!onlyKeys(value, ['answers']) || !Array.isArray(value.answers)) {
    throw inputError('Question answer must be an object with only an answers array')
  }
  const answers: { id: string; selected: string[]; custom?: string }[] = []
  for (const item of value.answers) {
    if (!record(item) || !onlyKeys(item, ['id', 'selected', 'custom'])) {
      throw inputError('Question answer items may only contain id, selected and custom')
    }
    if (typeof item.id !== 'string') throw inputError('Question answer id must be a string')
    if (!Array.isArray(item.selected) || !item.selected.every(choice => typeof choice === 'string')) {
      throw inputError('Question answer selected must be an array of strings')
    }
    if (item.custom !== undefined && typeof item.custom !== 'string') {
      throw inputError('Question answer custom must be a string')
    }
    answers.push({
      id: item.id,
      selected: [...item.selected],
      ...(item.custom === undefined ? {} : { custom: item.custom }),
    })
  }
  return { answers }
}
