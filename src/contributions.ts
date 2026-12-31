import { readFile, stat } from 'node:fs/promises'
import type { NativeOpenSessionOptions, NativeScopedMcpServer } from '@xmoon76/dsh-pi-tui/native-client'
import { codeOf, inputError, messageOf } from './errors.js'

export type ContributionFiles = { systemPromptFile?: string; mcpServersFile?: string }

function readFailure(label: string, error: unknown): unknown {
  if (typeof error === 'object' && error !== null && 'name' in error && error.name === 'AbortError') return error
  const code = codeOf(error)
  const message = messageOf(error)
  const detail = code !== undefined && !message.includes(code) ? `${code}: ${message}` : message
  return inputError(`Cannot read ${label} file: ${detail}`)
}

async function literal(path: string, label: string, signal: AbortSignal): Promise<string> {
  signal.throwIfAborted()
  let info
  try { info = await stat(path) } catch (error) { throw readFailure(label, error) }
  if (!info.isFile()) throw inputError(`Cannot read ${label} file: not a regular file.`)
  let bytes: Buffer
  try { bytes = await readFile(path, { signal }) } catch (error) { throw readFailure(label, error) }
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
  } catch {
    throw inputError('Cannot read ' + label + ' file as UTF-8.')
  }
}

export async function readContributionOptions(files: ContributionFiles, signal: AbortSignal): Promise<NativeOpenSessionOptions | undefined> {
  const { systemPromptFile, mcpServersFile } = files
  if (systemPromptFile === undefined && mcpServersFile === undefined) return
  const systemPromptAppend = systemPromptFile === undefined ? undefined : await literal(systemPromptFile, 'SystemPrompt', signal)
  if (systemPromptAppend === '') throw inputError('SystemPrompt file must not be empty.')
  let mcpServers: NativeScopedMcpServer[] | undefined
  if (mcpServersFile !== undefined) {
    const text = await literal(mcpServersFile, 'MCP servers', signal)
    let parsed: unknown
    try { parsed = JSON.parse(text) } catch { throw inputError('MCP servers file must contain valid JSON.') }
    // The SDK owns full declaration validation; do not normalize or rewrite input.
    if (!Array.isArray(parsed) || parsed.length === 0) throw inputError('MCP servers file must contain a nonempty JSON array.')
    mcpServers = parsed as NativeScopedMcpServer[]
  }
  return { ...(systemPromptAppend === undefined ? {} : { systemPromptAppend }), ...(mcpServers === undefined ? {} : { mcpServers }) }
}
