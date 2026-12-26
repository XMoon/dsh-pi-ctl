import type { NativeSessionEvent, NativeSessionEventEntry, NativeSessionWaitResult } from '@xmoon76/dsh-pi-tui/native-client'
import type { Result } from './output.js'

type JsonObject = Record<string, unknown>
type Projector = (data: JsonObject) => JsonObject | undefined

const ARGUMENT_LIMIT = 512
const RESULT_TEXT_LIMIT = 4096

function isObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isString(value: unknown): value is string {
  return typeof value === 'string'
}

function isFiniteInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && Number.isInteger(value)
}

function bounded(value: string, limit: number): { value: string; truncated: boolean } {
  if (value.length <= limit) return { value, truncated: false }
  let end = limit
  const last = value.charCodeAt(end - 1)
  if (last >= 0xd800 && last <= 0xdbff) end -= 1
  return { value: value.slice(0, end), truncated: true }
}

// A non-text block never carries its stored bytes or provider-private data.
function blockSummary(block: JsonObject): JsonObject {
  const summary: JsonObject = { type: block.type }
  if (block.type !== 'image' && block.type !== 'file') return summary
  const attachment = block.attachment
  if (isObject(attachment)) {
    if (isString(attachment.attachmentId)) summary.attachmentId = attachment.attachmentId
    if (isString(attachment.name)) summary.name = attachment.name
    if (isString(attachment.mediaType)) summary.mediaType = attachment.mediaType
  }
  if (block.offloaded === true) summary.offloaded = true
  return summary
}

function contentSummary(content: readonly unknown[]): { text: string | undefined; nonTextBlocks: JsonObject[] } | undefined {
  const texts: string[] = []
  const nonTextBlocks: JsonObject[] = []
  for (const value of content) {
    if (!isObject(value) || !isString(value.type)) return undefined
    if (value.type === 'text') {
      if (!isString(value.text)) return undefined
      texts.push(value.text)
    } else nonTextBlocks.push(blockSummary(value))
  }
  return { text: texts.length === 0 ? undefined : texts.join('\n'), nonTextBlocks }
}

function projectUserMessage(data: JsonObject): JsonObject | undefined {
  if (data.role !== 'user' || !isString(data.id) || !Array.isArray(data.content)) return undefined
  const content = contentSummary(data.content)
  if (content === undefined) return undefined
  const payload: JsonObject = { role: 'user', id: data.id }
  if (isObject(data.source) && isString(data.source.kind)) payload.sourceKind = data.source.kind
  if (content.text !== undefined) payload.text = content.text
  if (content.nonTextBlocks.length > 0) payload.nonTextBlocks = content.nonTextBlocks
  return payload
}

function projectAssistantMessage(data: JsonObject): JsonObject | undefined {
  if (!isFiniteInteger(data.turn) || !isFiniteInteger(data.step)) return undefined
  const message = data.message
  if (!isObject(message) || message.role !== 'assistant' || !isString(message.id) || !Array.isArray(message.content)) return undefined
  const texts: string[] = []
  const toolCalls: JsonObject[] = []
  const omitted = new Map<string, number>()
  for (const value of message.content) {
    if (!isObject(value) || !isString(value.type)) return undefined
    if (value.type === 'text') {
      if (!isString(value.text)) return undefined
      texts.push(value.text)
    } else if (value.type === 'tool-call') {
      if (!isString(value.id) || !isString(value.name) || !isString(value.arguments)) return undefined
      const argumentsValue = bounded(value.arguments, ARGUMENT_LIMIT)
      const call: JsonObject = { id: value.id, name: value.name, arguments: argumentsValue.value }
      if (argumentsValue.truncated) call.argumentsTruncated = true
      toolCalls.push(call)
    } else omitted.set(value.type, (omitted.get(value.type) ?? 0) + 1)
  }
  const payload: JsonObject = { turn: data.turn, step: data.step, role: 'assistant', id: message.id }
  if (texts.length > 0) payload.text = texts.join('\n')
  if (toolCalls.length > 0) payload.toolCalls = toolCalls
  if (omitted.size > 0) payload.omittedBlocks = [...omitted].map(([type, count]) => ({ type, count }))
  if (data.usage !== undefined) payload.usage = data.usage
  if (data.interrupted === true) payload.interrupted = true
  return payload
}

function projectToolCall(data: JsonObject): JsonObject | undefined {
  if (!isFiniteInteger(data.turn) || !isFiniteInteger(data.step)
    || !isString(data.callId) || !isString(data.name) || !isString(data.arguments)) return undefined
  const argumentsValue = bounded(data.arguments, ARGUMENT_LIMIT)
  return {
    turn: data.turn,
    step: data.step,
    callId: data.callId,
    name: data.name,
    arguments: argumentsValue.value,
    ...(argumentsValue.truncated ? { argumentsTruncated: true } : {}),
  }
}

function projectToolResult(data: JsonObject): JsonObject | undefined {
  if (!isFiniteInteger(data.turn) || !isFiniteInteger(data.step)) return undefined
  const message = data.message
  if (!isObject(message) || message.role !== 'tool' || !isString(message.id)
    || !isString(message.toolCallId) || !Array.isArray(message.content)) return undefined
  const content = contentSummary(message.content)
  if (content === undefined) return undefined
  const payload: JsonObject = {
    turn: data.turn,
    step: data.step,
    role: 'tool',
    id: message.id,
    toolCallId: message.toolCallId,
  }
  if (message.isError === true) payload.isError = true
  if (content.text !== undefined) {
    const text = bounded(content.text, RESULT_TEXT_LIMIT)
    payload.text = text.value
    if (text.truncated) payload.textTruncated = true
  }
  if (content.nonTextBlocks.length > 0) payload.nonTextBlocks = content.nonTextBlocks
  if (isObject(data.error) && isString(data.error.name) && isString(data.error.code)) {
    payload.error = { name: data.error.name, code: data.error.code }
  }
  return payload
}

function projectDeliverables(data: JsonObject): JsonObject | undefined {
  if (typeof data.turn !== 'number' || !isString(data.callId) || !Array.isArray(data.files)) return undefined
  const files: JsonObject[] = []
  for (const value of data.files) {
    if (!isObject(value)) continue
    const { path, description } = value
    if (!isString(path) || path.length === 0) continue
    if (description !== undefined && !isString(description)) continue
    files.push({ path, ...(description === undefined ? {} : { description }) })
  }
  return { turn: data.turn, callId: data.callId, files }
}

function projectTurnStart(data: JsonObject): JsonObject | undefined {
  return isFiniteInteger(data.turn) ? { turn: data.turn } : undefined
}

function projectTurnEnd(data: JsonObject): JsonObject | undefined {
  if (!isFiniteInteger(data.turn) || !isObject(data.reason) || !isString(data.reason.kind)) return undefined
  return { turn: data.turn, reason: data.reason }
}

function projectStep(data: JsonObject): JsonObject | undefined {
  if (!isFiniteInteger(data.turn) || !isFiniteInteger(data.step)) return undefined
  return { turn: data.turn, step: data.step }
}

const projectors = new Map<string, Projector>([
  ['user/message', projectUserMessage],
  ['assistant/message', projectAssistantMessage],
  ['tool/call', projectToolCall],
  ['tool/result', projectToolResult],
  ['deliverables/presented', projectDeliverables],
  ['turn/start', projectTurnStart],
  ['turn/end', projectTurnEnd],
  ['step/start', projectStep],
  ['step/end', projectStep],
])

function projectEvent(event: NativeSessionEvent): JsonObject {
  const record: JsonObject = { seq: event.seq, time: event.time, type: event.type }
  if (event.surfaceOp !== undefined) record.surfaceOp = event.surfaceOp
  if (event.sourceEventSeqs !== undefined) record.sourceEventSeqs = event.sourceEventSeqs
  if (event.ignorable === true) record.ignorable = true
  if (isObject(event.data)) {
    const payload = projectors.get(event.type)?.(event.data)
    if (payload !== undefined) return { ...record, ...payload }
    if (isFiniteInteger(event.data.turn)) record.turn = event.data.turn
    if (isFiniteInteger(event.data.step)) record.step = event.data.step
  }
  record.dataOmitted = true
  return record
}

function projectEntries(entries: readonly NativeSessionEventEntry[]): JsonObject[] {
  const records: JsonObject[] = []
  for (const entry of entries) {
    if (entry.type === 'event') records.push(projectEvent(entry.event))
  }
  return records
}

// Compact is a presentation view over the already-returned DTO. It never
// recomputes a cursor, window, stopping reason or official output truncation.
export function compactReadResult(result: Result): Result {
  if (result.kind !== 'ok') return result
  const value = result.value as { cursor: number; hasMore: boolean; records: readonly NativeSessionEventEntry[] }
  return { ...result, value: { ...value, compact: true, records: projectEntries(value.records) } }
}

export function compactWaitResult(result: Result): Result {
  if (result.kind !== 'ok') return result
  const value = result.value as NativeSessionWaitResult
  return {
    ...result,
    value: {
      ...value,
      compact: true,
      output: { ...value.output, records: projectEntries(value.output.records) },
    },
  }
}

export function omitWaitOutput(result: Result): Result {
  if (result.kind !== 'ok') return result
  const value = result.value as NativeSessionWaitResult
  return { ...result, value: { reason: value.reason, state: value.state, outputOmitted: true } }
}
