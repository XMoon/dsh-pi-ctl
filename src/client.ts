import type { NativeClient, NativeClientStatus, NativeSession } from '@xmoon76/dsh-pi-tui/native-client'
import type { Discovery } from './discovery.js'
import { CliError } from './errors.js'

export function requireMethod<T extends object, K extends keyof T>(owner: T, method: K): void {
  if (typeof owner[method] !== 'function') throw new CliError('CTL_SDK_CAPABILITY', `Installed Native Client does not support ${String(method)}`)
}

export function currentStatus(client: NativeClient): NativeClientStatus {
  const status = client.status()
  if (status.kind !== 'ok') throw new CliError(status.code, status.message)
  if (status.value.identity.protocol !== 'dsh-pi-tui/local/3') {
    throw new CliError('CTL_SDK_PROTOCOL', `Native Client protocol ${status.value.identity.protocol} is not qualified; require dsh-pi-tui/local/3`)
  }
  if (status.value.transport !== 'connected') throw new CliError('CTL_HOST_DISCONNECTED', 'Host carrier is not connected')
  return status.value
}

// The process owns only its Client and retained Session reference.
export async function withClient<T>(
  discovery: Discovery,
  signal: AbortSignal,
  action: (client: NativeClient, status: NativeClientStatus) => Promise<T>,
  cleanupFailure: (error: unknown) => void,
): Promise<T> {
  const previous = process.env.DSH_HOME
  process.env.DSH_HOME = discovery.dshHome
  let client: NativeClient | undefined
  try {
    client = await discovery.sdk.attachNativeClient({ dshAnchor: discovery.dshAnchor, profile: discovery.profile, signal })
    return await action(client, currentStatus(client))
  } finally {
    try {
      await client?.close()
    } catch (error) {
      // A teardown failure must not erase an already-known write receipt.
      cleanupFailure(error)
    } finally {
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
