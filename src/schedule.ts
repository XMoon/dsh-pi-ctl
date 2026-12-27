import type { NativeSchedulePatch, NativeScheduleTargetRequest, NativeScheduleTiming } from '@xmoon76/dsh-pi-tui/native-client'
import { jsonInput } from './attachments.js'
import { inputError } from './errors.js'

type JsonObject = Record<string, unknown>
type HostPath = (value: string) => string

function scheduleObject(value: unknown, label: string): JsonObject {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw inputError(`${label} must be a JSON object`)
  return value as JsonObject
}

function scheduleKeys(value: JsonObject, label: string, allowed: readonly string[], required: readonly string[] = allowed): void {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) throw inputError(`${label} has unknown field ${JSON.stringify(key)}`)
  }
  for (const key of required) {
    if (!Object.hasOwn(value, key)) throw inputError(`${label} requires ${key}`)
  }
}

function scheduleText(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.trim() === '') throw inputError(`${label} must be a non-empty string`)
  return value
}

function schedulePositiveInteger(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) throw inputError(`${label} must be a positive safe integer`)
  return value
}

function scheduleWeekdays(value: unknown): number[] {
  if (!Array.isArray(value) || value.length === 0
    || value.some(day => typeof day !== 'number' || !Number.isSafeInteger(day) || day < 1 || day > 7)
    || new Set(value).size !== value.length) {
    throw inputError('timing.weekly.weekdays must be a non-empty array of unique ISO weekdays (1-7)')
  }
  return [...(value as number[])]
}

export function scheduleTiming(raw: string): NativeScheduleTiming {
  const value = scheduleObject(jsonInput(raw, 'timing'), 'timing')
  const kind = value.kind
  if (kind === 'after') {
    scheduleKeys(value, 'timing', ['kind', 'after_seconds'])
    return { kind: 'after', after_seconds: schedulePositiveInteger(value.after_seconds, 'timing.after_seconds') }
  }
  if (kind === 'at') {
    scheduleKeys(value, 'timing', ['kind', 'at'])
    if (typeof value.at === 'string') return { kind: 'at', at: scheduleText(value.at, 'timing.at') }
    const at = scheduleObject(value.at, 'timing.at')
    scheduleKeys(at, 'timing.at', ['date', 'time', 'time_zone'])
    return { kind: 'at', at: {
      date: scheduleText(at.date, 'timing.at.date'),
      time: scheduleText(at.time, 'timing.at.time'),
      time_zone: scheduleText(at.time_zone, 'timing.at.time_zone'),
    } }
  }
  if (kind === 'every') {
    scheduleKeys(value, 'timing', ['kind', 'every_seconds'])
    return { kind: 'every', every_seconds: schedulePositiveInteger(value.every_seconds, 'timing.every_seconds') }
  }
  if (kind === 'daily') {
    scheduleKeys(value, 'timing', ['kind', 'daily'])
    const daily = scheduleObject(value.daily, 'timing.daily')
    scheduleKeys(daily, 'timing.daily', ['time', 'time_zone'])
    return { kind: 'daily', daily: {
      time: scheduleText(daily.time, 'timing.daily.time'),
      time_zone: scheduleText(daily.time_zone, 'timing.daily.time_zone'),
    } }
  }
  if (kind === 'weekly') {
    scheduleKeys(value, 'timing', ['kind', 'weekly'])
    const weekly = scheduleObject(value.weekly, 'timing.weekly')
    scheduleKeys(weekly, 'timing.weekly', ['time', 'time_zone', 'weekdays'])
    return { kind: 'weekly', weekly: {
      time: scheduleText(weekly.time, 'timing.weekly.time'),
      time_zone: scheduleText(weekly.time_zone, 'timing.weekly.time_zone'),
      weekdays: scheduleWeekdays(weekly.weekdays),
    } }
  }
  if (kind === 'cron') {
    scheduleKeys(value, 'timing', ['kind', 'cron'])
    const cron = scheduleObject(value.cron, 'timing.cron')
    scheduleKeys(cron, 'timing.cron', ['expression', 'time_zone'])
    return { kind: 'cron', cron: {
      expression: scheduleText(cron.expression, 'timing.cron.expression'),
      time_zone: scheduleText(cron.time_zone, 'timing.cron.time_zone'),
    } }
  }
  if (kind === 'rrule') {
    scheduleKeys(value, 'timing', ['kind', 'rrule'])
    return { kind: 'rrule', rrule: scheduleText(value.rrule, 'timing.rrule') }
  }
  throw inputError('timing.kind must be one of after, at, every, daily, weekly, cron, rrule')
}

function scheduleCreateSpec(value: unknown, hostPath: HostPath): { workspaceId?: string; cwd?: string; agentPreset?: string } {
  const create = scheduleObject(value, 'target.create')
  scheduleKeys(create, 'target.create', ['workspaceId', 'cwd', 'agentPreset'], [])
  if (create.workspaceId !== undefined && create.cwd !== undefined) {
    throw inputError('target.create.workspaceId and target.create.cwd are mutually exclusive')
  }
  return {
    ...(create.workspaceId === undefined ? {} : { workspaceId: scheduleText(create.workspaceId, 'target.create.workspaceId') }),
    ...(create.cwd === undefined ? {} : { cwd: hostPath(scheduleText(create.cwd, 'target.create.cwd')) }),
    ...(create.agentPreset === undefined ? {} : { agentPreset: scheduleText(create.agentPreset, 'target.create.agentPreset') }),
  }
}

export function scheduleTarget(raw: string, hostPath: HostPath): NativeScheduleTargetRequest {
  const value = scheduleObject(jsonInput(raw, 'target'), 'target')
  const kind = value.kind
  if (kind === 'session') {
    scheduleKeys(value, 'target', ['kind', 'sessionId'])
    return { kind: 'session', sessionId: scheduleText(value.sessionId, 'target.sessionId') }
  }
  if (kind === 'new_once' || kind === 'new') {
    scheduleKeys(value, 'target', ['kind', 'create'], ['kind'])
    if (value.create === undefined) return { kind }
    const create = scheduleCreateSpec(value.create, hostPath)
    return { kind, create }
  }
  throw inputError('target.kind must be one of session, new_once, new')
}

export interface SchedulePatchInput {
  readonly title?: string
  readonly prompt?: string
  readonly timing?: string
  readonly target?: string
  readonly active?: string
}

export function schedulePatch(input: SchedulePatchInput, hostPath: HostPath): NativeSchedulePatch {
  const patch: {
    title?: string
    prompt?: string
    timing?: NativeScheduleTiming
    target?: NativeScheduleTargetRequest
    active?: boolean
  } = {}
  if (input.title !== undefined) patch.title = scheduleText(input.title, 'title')
  if (input.prompt !== undefined) patch.prompt = scheduleText(input.prompt, 'prompt')
  if (input.timing !== undefined) patch.timing = scheduleTiming(input.timing)
  if (input.target !== undefined) patch.target = scheduleTarget(input.target, hostPath)
  if (input.active !== undefined) patch.active = scheduleActive(input.active)
  if (Object.keys(patch).length === 0) {
    throw inputError('schedule edit requires at least one of --title, --prompt/--stdin, --timing, --target, or --active')
  }
  return patch
}

export function scheduleActive(value: string): boolean {
  if (value !== 'true' && value !== 'false') throw inputError('--active must be true or false')
  return value === 'true'
}

export function scheduleHistoryLimit(value: number | undefined): number {
  const limit = value ?? 20
  if (limit > 100) throw inputError('--limit must be an integer between 1 and 100')
  return limit
}

export function scheduleExpectedUpdatedAt(value: string | undefined): string | null | undefined {
  if (value === undefined) return undefined
  if (value === 'null') return null
  return scheduleText(value, '--expected-updated-at')
}
