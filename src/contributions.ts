import { readFile, stat } from 'node:fs/promises'
import type { NativeOpenSessionOptions, NativeScopedMcpServer } from '@xmoon76/dsh-pi-tui/native-client'
import { inputError } from './errors.js'

export type ContributionFiles = { systemPromptFile?: string; mcpServersFile?: string }

async function literal(path: string, label: string, signal: AbortSignal): Promise<string> {
  try {
    if (!(await stat(path)).isFile()) throw Error('Not a file')
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await readFile(path, { signal }))
  } catch {
    throw inputError('Cannot read ' + label + ' file as UTF-8.')
  }
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
function entries(value: unknown): boolean {
  return Array.isArray(value) && value.every(entry => record(entry)
    && typeof entry.name === 'string' && typeof entry.value === 'string')
}
function servers(value: unknown): value is NativeScopedMcpServer[] {
  return Array.isArray(value) && value.length > 0 && value.every(server =>
    record(server) && typeof server.name === 'string' && (server.type === 'http'
      ? typeof server.url === 'string' && entries(server.headers)
      : server.type === undefined && typeof server.command === 'string'
        && Array.isArray(server.args) && server.args.every(arg => typeof arg === 'string') && entries(server.env)))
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
    if (!servers(parsed)) throw inputError('MCP servers file must contain a nonempty array of stdio or HTTP server declarations.')
    mcpServers = parsed
  }
  return { ...(systemPromptAppend === undefined ? {} : { systemPromptAppend }), ...(mcpServers === undefined ? {} : { mcpServers }) }
}
