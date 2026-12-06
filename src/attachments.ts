import { readFile, stat } from 'node:fs/promises'
import { basename } from 'node:path'
import type { NativeCommandAttachment, NativeImageAttachmentRef } from '@xmoon76/dsh-pi-tui/native-client'
import { inputError, messageOf } from './errors.js'

export function jsonInput(value: string, label: string): unknown {
  try { return JSON.parse(value) }
  catch { throw inputError(label + ' must be valid JSON') }
}

function objectInput(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw inputError(label + ' must be a JSON object')
  return value as Record<string, unknown>
}

export function imageRef(value: string): NativeImageAttachmentRef {
  // The installed SDK validates and captures the actual official reference.
  return objectInput(jsonInput(value, 'image reference'), 'image reference') as unknown as NativeImageAttachmentRef
}

export function collectAttachment(value: string, previous: string[]): string[] {
  return [...previous, value]
}

export async function readAttachments(values: readonly string[], signal: AbortSignal): Promise<NativeCommandAttachment[]> {
  const parts: NativeCommandAttachment[] = []
  for (const value of values) {
    const item = objectInput(jsonInput(value, 'attachment'), 'attachment')
    const { type, path, name, mediaType } = item
    if ((type !== 'file' && type !== 'image') || typeof path !== 'string' || !path.trim()
      || (name !== undefined && (typeof name !== 'string' || !name.trim()))
      || Object.keys(item).some(key => !['type', 'path', 'name', ...(type === 'image' ? ['mediaType'] : [])].includes(key))) {
      throw inputError('Attachment requires type, local path, and optional name; images also require mediaType')
    }
    if (type === 'image' && mediaType !== 'image/png' && mediaType !== 'image/jpeg'
      && mediaType !== 'image/webp' && mediaType !== 'image/gif') throw inputError('Unsupported image mediaType')
    let bytes: Uint8Array
    try {
      if (!(await stat(path)).isFile()) throw Error('not a regular file')
      bytes = await readFile(path, { signal })
    } catch (error) {
      throw inputError('Cannot read local attachment ' + path + ': ' + messageOf(error))
    }
    if (type === 'file') parts.push({ type, name: name ?? basename(path), bytes })
    else parts.push({ type, mediaType: mediaType as NativeImageAttachmentRef['mediaType'], bytes, ...(name === undefined ? {} : { name }) })
  }
  return parts
}
