import type { NativeClient, NativeRemoteClient, NativeClientStatus, NativeRemoteClientStatus, NativeSession, NativeAttachOptions } from '@xmoon76/dsh-pi-tui/native-client'
import type { HostTarget } from './config.js'
import type { Discovery } from './discovery.js'
import { requireRemoteAttach } from './discovery.js'
import { CliError } from './errors.js'

export type NativeRoot = NativeClient | NativeRemoteClient
export type NativeRootStatus = NativeClientStatus | NativeRemoteClientStatus

export function currentStatus(client: NativeRoot): NativeRootStatus {
  const status = client.status()
  if (status.kind !== 'ok') throw new CliError(status.code, status.message)
  return status.value
}

export type AttachOptions = Pick<NativeAttachOptions, 'onQuestion' | 'onApproval' | 'interactionMode' | 'expectedScopeId' | 'expectedInstanceId'>

// The process owns only its Client and retained Session reference.
export async function withClient<T>(
  discovery: Discovery,
  target: HostTarget,
  signal: AbortSignal,
  action: (client: NativeRoot, status: NativeRootStatus) => Promise<T>,
  cleanupFailure: (error: unknown) => void,
  attachOptions?: AttachOptions,
): Promise<T> {
  signal.throwIfAborted()
  const previous = process.env.DSH_HOME
  process.env.DSH_HOME = discovery.dshHome
  let client: NativeRoot | undefined
  let keepalive: ReturnType<typeof setInterval> | undefined
  try {
    // A referenced timer holds the loop only while cooperative attach or late cleanup is pending.
    keepalive = setInterval(() => {}, 60_000)
    if (target.kind === 'local') {
      client = await discovery.sdk.attachNativeClient({ dshAnchor: discovery.dshAnchor, profile: discovery.profile, signal, ...attachOptions })
    } else {
      const attachRemote = requireRemoteAttach(discovery)
      client = await attachRemote.call(discovery.sdk, {
        dshAnchor: discovery.dshAnchor, profile: discovery.profile, baseUrl: target.baseUrl, signal, ...attachOptions,
      })
    }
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

export async function withCredentialHome<T>(discovery: Discovery, signal: AbortSignal, action: () => Promise<T>): Promise<T> {
  signal.throwIfAborted()
  const previous = process.env.DSH_HOME
  process.env.DSH_HOME = discovery.dshHome
  let keepalive: ReturnType<typeof setInterval> | undefined
  try {
    keepalive = setInterval(() => {}, 60_000)
    return await action()
  } finally {
    clearInterval(keepalive)
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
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
