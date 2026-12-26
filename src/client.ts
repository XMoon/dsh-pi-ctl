import type { NativeClient, NativeClientStatus, NativeSession, NativeAttachOptions } from '@xmoon76/dsh-pi-tui/native-client'
import type { Discovery } from './discovery.js'
import { CliError } from './errors.js'

export function currentStatus(client: NativeClient): NativeClientStatus {
  const status = client.status()
  if (status.kind !== 'ok') throw new CliError(status.code, status.message)
  return status.value
}

export type AttachOptions = Pick<NativeAttachOptions, 'onQuestion' | 'onApproval' | 'interactionMode' | 'expectedScopeId' | 'expectedInstanceId'>

// The process owns only its Client and retained Session reference.
export async function withClient<T>(
  discovery: Discovery,
  signal: AbortSignal,
  action: (client: NativeClient, status: NativeClientStatus) => Promise<T>,
  cleanupFailure: (error: unknown) => void,
  attachOptions?: AttachOptions,
): Promise<T> {
  signal.throwIfAborted()
  const previous = process.env.DSH_HOME
  process.env.DSH_HOME = discovery.dshHome
  let client: NativeClient | undefined
  let keepalive: ReturnType<typeof setInterval> | undefined
  try {
    // A referenced timer holds the loop only while cooperative attach or late cleanup is pending.
    keepalive = setInterval(() => {}, 60_000)
    client = await discovery.sdk.attachNativeClient({ dshAnchor: discovery.dshAnchor, profile: discovery.profile, signal, ...attachOptions })
    signal.throwIfAborted()
    clearInterval(keepalive)
    keepalive = undefined
    return await action(client, currentStatus(client))
  } finally {
    try {
      await client?.close()
    } catch (error) {
      // A teardown failure must not erase an already-known write receipt.
      cleanupFailure(error)
    } finally {
      clearInterval(keepalive)
      if (previous === undefined) delete process.env.DSH_HOME
      else process.env.DSH_HOME = previous
    }
  }
}

export async function withSession<T>(
  session: NativeSession,
  action: (session: NativeSession) => Promise<T>,
  cleanupFailure: (error: unknown) => void,
): Promise<T> {
  try {
    return await action(session)
  } finally {
    try { await session.close() } catch (error) { cleanupFailure(error) }
  }
}
