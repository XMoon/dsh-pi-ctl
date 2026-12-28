import type { NativeJsonValue, NativeRootHistoryOptions, NativeSessionEventEntry } from '@xmoon76/dsh-pi-tui/native-client'
import type { NativeRoot } from './client.js'
import type { Result } from './output.js'

export interface DeliverableItem {
  readonly seq: number
  readonly time: number
  readonly fileIndex: number
  readonly turn: number
  readonly callId: string
  readonly path: string
  readonly description?: string
}

export interface DeliverablesOptions {
  readonly beforeSeq?: number
  readonly throughSeq?: number
  readonly maxMessages?: number
  readonly pageLimit?: number
  readonly signal: AbortSignal
}

type JsonObject = { readonly [key: string]: NativeJsonValue }

function isJsonObject(value: NativeJsonValue | undefined): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isJsonArray(value: NativeJsonValue | undefined): value is readonly NativeJsonValue[] {
  return Array.isArray(value)
}

// Only the canonical deliverables/presented event is an authority for a
// declaration. Assistant text, tool output or arbitrary paths are never parsed.
function deliverableItems(entry: NativeSessionEventEntry): DeliverableItem[] {
  if (entry.type !== 'event' || entry.event.type !== 'deliverables/presented') return []
  const data = entry.event.data
  if (!isJsonObject(data)) return []
  const { turn, callId, files } = data
  if (typeof turn !== 'number' || typeof callId !== 'string' || !isJsonArray(files)) return []
  const items: DeliverableItem[] = []
  for (let fileIndex = 0; fileIndex < files.length; fileIndex++) {
    const file = files[fileIndex]
    if (!isJsonObject(file)) continue
    const { path, description } = file
    if (typeof path !== 'string' || path.length === 0) continue
    if (description !== undefined && typeof description !== 'string') continue
    items.push({
      seq: entry.event.seq,
      time: entry.event.time,
      fileIndex,
      turn,
      callId,
      path,
      ...(description === undefined ? {} : { description }),
    })
  }
  return items
}

function earliestSeq(records: readonly NativeSessionEventEntry[]): number | undefined {
  let earliest: number | undefined
  for (const entry of records) {
    const seq = entry.event.seq
    if (earliest === undefined || seq < earliest) earliest = seq
  }
  return earliest
}

// One fixed cut, older pages only; any page failure is returned without a
// partial ok. Non-progress stops keep hasMore/complete honest.
export async function readDeliverables(client: NativeRoot, sessionId: string, options: DeliverablesOptions): Promise<Result> {
  const { beforeSeq, throughSeq, maxMessages, signal } = options
  const pageLimit = options.pageLimit ?? 10
  const historyOptions = (before: number | undefined): NativeRootHistoryOptions => ({
    ...(before === undefined ? {} : { beforeSeq: before }),
    ...(throughSeq === undefined ? {} : { throughSeq }),
    ...(maxMessages === undefined ? {} : { maxMessages }),
    signal,
  })

  const first = await client.readSession(sessionId, historyOptions(beforeSeq))
  if (first.kind !== 'ok') return first
  const cursor = first.value.cursor
  const cut = throughSeq !== undefined ? throughSeq : cursor
  const items = new Map<string, DeliverableItem>()
  const collect = (records: readonly NativeSessionEventEntry[]): void => {
    for (const entry of records) {
      for (const item of deliverableItems(entry)) items.set(item.seq + ':' + item.fileIndex, item)
    }
  }
  collect(first.value.records)
  let current = first.value
  let pagesRead = 1
  let previousBeforeSeq = beforeSeq

  while (current.hasMore && pagesRead < pageLimit) {
    const earliest = earliestSeq(current.records)
    if (current.records.length === 0 || earliest === undefined || earliest <= 0
      || (previousBeforeSeq !== undefined && earliest >= previousBeforeSeq)) break
    if (signal.aborted) {
      return { kind: 'unavailable', code: 'NATIVE_READ_CANCELLED', message: 'The deliverables read was cancelled.' }
    }
    const next = await client.readSession(sessionId, {
      throughSeq: cut,
      beforeSeq: earliest,
      ...(maxMessages === undefined ? {} : { maxMessages }),
      signal,
    })
    if (next.kind !== 'ok') return next
    previousBeforeSeq = earliest
    pagesRead += 1
    current = next.value
    collect(current.records)
  }

  const ordered = [...items.values()].sort((a, b) => a.seq - b.seq || a.fileIndex - b.fileIndex)
  return {
    kind: 'ok',
    value: {
      sessionId,
      cursor,
      throughSeq: cut,
      pagesRead,
      hasMore: current.hasMore,
      complete: !current.hasMore,
      items: ordered,
    },
  }
}
