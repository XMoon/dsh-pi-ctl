import { mkdirSync, writeFileSync, mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { compactFixtures, waitState } from './compact-fixture.mjs'

const parent = resolve('.ctl-test')
mkdirSync(parent, { recursive: true, mode: 0o700 })
const compactRecordSets = Object.fromEntries(Object.entries(compactFixtures).map(([name, fixture]) => [name, fixture.records]))

// This is a CLI-composition test double for the external installed SDK and
// path helpers. It makes no claim about real DSH, wire or process identity.
export function consumer({ remoteExports = [], localAttach = true } = {}) {
  const root = mkdtempSync(join(parent, 'consumer-'))
  const runtime = join(root, 'runtime', 'node_modules')
  const dshHome = join(root, 'home')
  const profile = 'chosen'
  const profileDir = join(dshHome, 'profiles', profile)
  const trace = join(root, 'calls.jsonl')
  function pkg(base, name, metadata, source) {
    const dir = join(base, name)
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name, version: '1.0.0', type: 'module', ...metadata }))
    if (source !== undefined) writeFileSync(join(dir, 'index.mjs'), source)
    return dir
  }
  function start(args, extra = {}) {
    return spawn(process.execPath, [resolve('dist/cli.js'), ...args], { env: commandEnv(extra), stdio: process.platform === 'win32' ? ['pipe', 'pipe', 'pipe', 'ipc'] : ['pipe', 'pipe', 'pipe'] })
  }
  const dshDir = pkg(runtime, '@deepseek-ai/dsh', { version: '0.2.2-rc.5', bin: { dsh: 'bin.js' } })
  const anchor = join(dshDir, 'package.json')
  writeFileSync(join(dshDir, 'bin.js'), '#!/usr/bin/env node\n', { mode: 0o755 })
  pkg(runtime, '@deepseek-ai/dsh-home-paths', { exports: './index.mjs' }, `
    import { resolve } from 'node:path'
    import { appendFileSync } from 'node:fs'
    import { once } from 'node:events'
    if (process.env.FIXTURE_BEFORE_ATTACH === 'pending') {
      // Discovery precedes attachNativeClient on Windows; forward its IPC signals once here.
      if (process.channel && !globalThis.__dshPiCtlFixtureIpcSignals) {
        globalThis.__dshPiCtlFixtureIpcSignals = true
        process.on('message', signal => { if (signal === 'SIGINT' || signal === 'SIGTERM') process.emit(signal) })
        process.channel.unref()
      }
      const note = method => appendFileSync(${JSON.stringify(trace)}, JSON.stringify({ method, args: [] }) + '\\n')
      note('beforeAttach.waiting')
      process.once('SIGINT', () => note('beforeAttach.signal'))
      process.once('SIGTERM', () => note('beforeAttach.signal'))
      process.stdin.resume()
      await once(process.stdin, 'data')
      process.stdin.pause()
      note('beforeAttach.released')
    }
    export const resolveDshHome = configured => resolve(configured ?? process.env.DSH_HOME ?? ${JSON.stringify(dshHome)})
  `)
  pkg(runtime, '@deepseek-ai/dsh-app-boot', { exports: './index.mjs' }, `
    import { join } from 'node:path'
    import { readFileSync } from 'node:fs'
    export const PROFILES_DIR = 'profiles'
    export const resolveProfileDir = (name, home) => join(home, 'profiles', name)
    export const readProfileManifest = (_, dir) => JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
  `)
  mkdirSync(profileDir, { recursive: true })
  writeFileSync(join(profileDir, 'package.json'), JSON.stringify({ dependencies: { '@xmoon76/dsh-pi-tui': '1.0.0' }, dsh: { profile: { bundles: ['@xmoon76/dsh-pi-tui'] } } }))
  const localAttachExport = localAttach ? 'export ' : ''
  const remoteAttachSource = remoteExports.includes('attach')
    ? "export async function attachRemoteNativeClient(opts) { return await attachNativeClientImplementation(opts, 'remote') }"
    : ''
  const remoteLoginSource = remoteExports.includes('login') ? `export async function loginNativeRemote(opts) {
  forwardFixtureIpcSignals()
  const hasRelogin = Object.hasOwn(opts, 'relogin')
  const relogin = opts.relogin === true
  const hasSignal = opts.signal instanceof AbortSignal
  record('loginNativeRemote', [opts.profile, opts.dshAnchor, process.env.DSH_HOME, opts.baseUrl, relogin, hasRelogin, hasSignal])
  process.once('exit', () => record('exit.dshHome', [process.env.DSH_HOME ?? null]))
  if (opts.signal?.aborted) throw Object.assign(new Error('Remote login cancelled'), { code: 'REMOTE_LOGIN_CANCELLED' })
  if (process.env.FIXTURE_LOGIN === 'wait-abort') {
    process.stdin.resume()
    try { if (!opts.signal.aborted) await once(opts.signal, 'abort') } finally { process.stdin.pause() }
    record('login.aborted', [opts.signal.aborted])
    throw Object.assign(new Error('Remote login cancelled'), { code: 'REMOTE_LOGIN_CANCELLED' })
  }
  if (process.env.FIXTURE_LOGIN === 'wait-input') {
    await once(process.stdin, 'data')
    process.stdin.pause()
  }
  if (process.env.FIXTURE_LOGIN_ERROR) throw Object.assign(new Error('Remote login fixture failed'), { code: process.env.FIXTURE_LOGIN_ERROR })
  return { kind: process.env.FIXTURE_LOGIN_KIND === 'already-authenticated' ? 'already-authenticated' : 'persisted', identity: remoteIdentity() }
}` : ''
  const remoteLogoutSource = remoteExports.includes('logout') ? `export async function logoutNativeRemote(opts) {
  forwardFixtureIpcSignals()
  record('logoutNativeRemote', [opts.profile, opts.dshAnchor, process.env.DSH_HOME, opts.baseUrl, opts.signal instanceof AbortSignal])
  process.once('exit', () => record('exit.dshHome', [process.env.DSH_HOME ?? null]))
  if (opts.signal?.aborted) throw Object.assign(new Error('Remote logout cancelled'), { code: 'REMOTE_LOGIN_CANCELLED' })
  if (process.env.FIXTURE_LOGOUT_ERROR) throw Object.assign(new Error('Remote logout fixture failed'), { code: process.env.FIXTURE_LOGOUT_ERROR })
  return process.env.FIXTURE_LOGOUT === 'absent' ? 'absent' : 'removed'
}` : ''
  const sdkDir = pkg(join(profileDir, 'node_modules'), '@xmoon76/dsh-pi-tui', { exports: { './package.json': './package.json', './native-client': './index.mjs' } }, `
    import { appendFileSync } from 'node:fs'
    import { once } from 'node:events'
    const record = (method, args = []) => appendFileSync(${JSON.stringify(trace)}, JSON.stringify({ method, args }) + '\\n')
    // Windows child.kill is termination, not a catchable console event.
    // Exercise the CLI's JS cancellation/receipt contract here; real
    // console delivery is qualified separately on the installed candidate.
    // The before-attach discovery path may already own the single IPC forwarder.
    function forwardFixtureIpcSignals() {
      if (process.channel && !globalThis.__dshPiCtlFixtureIpcSignals) {
        globalThis.__dshPiCtlFixtureIpcSignals = true
        process.on('message', signal => { if (signal === 'SIGINT' || signal === 'SIGTERM') process.emit(signal) })
        process.channel.unref()
      }
    }
    const remoteIdentity = () => ({ kind: 'remote', scopeId: 'scope', instanceId: 'instance', protocol: process.env.FIXTURE_PROTOCOL ?? 'dsh-pi-tui/remote/2', dshVersion: '0.4.0-rc.1', bundleVersion: '0.8.0', buildId: 'fixture-build', hostPlatform: process.env.FIXTURE_HOST_PLATFORM ?? 'linux' })
    const compactRecordSets = ${JSON.stringify(compactRecordSets)}
    const fixtureWaitState = ${JSON.stringify(waitState)}
    const waitPlan = process.env.FIXTURE_WAIT_PLAN ? JSON.parse(process.env.FIXTURE_WAIT_PLAN) : undefined
    if (waitPlan !== undefined) {
      process.on('SIGINT', () => record('waitAny.signal', ['SIGINT']))
      process.on('SIGTERM', () => record('waitAny.signal', ['SIGTERM']))
    }
    let gateListening = false
    let gateBuffer = ''
    const gateWaiters = new Map()
    function detachGateReaderIfIdle() {
      if (gateWaiters.size !== 0 || !gateListening) return
      gateListening = false
      gateBuffer = ''
      process.stdin.off('data', gateOnData)
      process.stdin.pause()
      process.stdin.unref?.()
    }
    function gateOnData(chunk) {
      gateBuffer += chunk.toString()
      for (;;) {
        const index = gateBuffer.indexOf('\\n')
        if (index < 0) break
        const line = gateBuffer.slice(0, index).trim()
        gateBuffer = gateBuffer.slice(index + 1)
        const resolveGate = gateWaiters.get(line)
        if (resolveGate) { gateWaiters.delete(line); resolveGate() }
      }
      detachGateReaderIfIdle()
    }
    function abandonGate(name) {
      gateWaiters.delete(name)
      detachGateReaderIfIdle()
    }
    function waitGate(name) {
      if (!gateListening) {
        gateListening = true
        process.stdin.on('data', gateOnData)
        process.stdin.ref?.()
        process.stdin.resume()
      }
      record('waitAny.gate', [name])
      return new Promise(resolve => {
        gateWaiters.set(name, resolve)
      })
    }
    const waitRecords = () => {
      const mode = process.env.FIXTURE_COMPACT
      return mode ? (compactRecordSets[mode] ?? []) : []
    }
    const waitOk = (reason, records = waitRecords()) => ({
      kind: 'ok',
      value: { reason, state: { ...fixtureWaitState }, output: { records, truncated: true } },
    })
    const waitFailure = name => {
      if (name === 'stale') return { kind: 'stale', code: 'NATIVE_GENERATION_STALE', message: 'Wait generation expired.' }
      if (name === 'closed') return { kind: 'closed', code: 'NATIVE_CLIENT_CLOSED', message: 'The Native Client is closed.' }
      if (name === 'unavailable') return { kind: 'unavailable', code: 'NATIVE_DISCONNECTED', message: 'No authenticated Host generation is current.' }
      if (name === 'not-dispatched') return { kind: 'not-dispatched', code: 'NATIVE_READ_NOT_DISPATCHED', message: 'The read was cancelled before dispatch.' }
      if (name === 'cancelled') return { kind: 'unavailable', code: 'NATIVE_READ_CANCELLED', message: 'The read was cancelled by the caller.' }
      throw new Error('unknown fixture wait failure: ' + name)
    }
    async function runWaitPlan(entry, signal) {
      const option = typeof entry === 'string' ? { reason: entry } : entry
      if (option.gate !== undefined) {
        const gatePromise = waitGate(option.gate)
        if (signal.aborted) {
          if (option.abortResult !== 'ignore') {
            abandonGate(option.gate)
            record('waitAny.aborted', [option.gate])
            return option.abortResult === 'not-dispatched'
              ? waitFailure('not-dispatched')
              : { kind: 'unavailable', code: 'NATIVE_READ_CANCELLED', message: 'The read was cancelled by the caller.' }
          }
          await gatePromise
        } else {
          let onAbort
          const aborted = new Promise(resolve => { onAbort = () => resolve(true); signal.addEventListener('abort', onAbort, { once: true }) })
          const outcome = await Promise.race([gatePromise.then(() => false), aborted])
          signal.removeEventListener('abort', onAbort)
          if (outcome) {
            if (option.abortResult === 'ignore') await gatePromise
            else {
              abandonGate(option.gate)
              record('waitAny.aborted', [option.gate])
              return option.abortResult === 'not-dispatched'
                ? waitFailure('not-dispatched')
                : { kind: 'unavailable', code: 'NATIVE_READ_CANCELLED', message: 'The read was cancelled by the caller.' }
            }
          }
        }
      }
      if (option.throw) throw Object.assign(new Error('Fixture wait failed'), { code: typeof option.throw === 'string' ? option.throw : 'FIXTURE_WAIT_FAILED' })
      if (option.failure) return waitFailure(option.failure)
      return waitOk(option.reason ?? 'idle')
    }
    const fixtureApiVersion = (() => {
      const raw = process.env.FIXTURE_API_VERSION
      if (raw === undefined) return 2
      const numeric = Number(raw)
      return raw.trim() !== '' && Number.isFinite(numeric) ? numeric : raw
    })()
    export const NATIVE_CLIENT_API_VERSION = fixtureApiVersion
    async function attachNativeClientImplementation(opts, mode) {
      forwardFixtureIpcSignals()
      const attachOptions = {}
      if (opts.interactionMode !== undefined) attachOptions.interactionMode = opts.interactionMode
      if (opts.expectedScopeId !== undefined) attachOptions.expectedScopeId = opts.expectedScopeId
      if (opts.expectedInstanceId !== undefined) attachOptions.expectedInstanceId = opts.expectedInstanceId
      if (mode === 'remote') {
        record('attachRemote', [opts.profile, opts.dshAnchor, process.env.DSH_HOME, opts.baseUrl, attachOptions])
        if (process.env.FIXTURE_REMOTE_ATTACH_ERROR) throw Object.assign(new Error('Remote attach fixture refused'), { code: process.env.FIXTURE_REMOTE_ATTACH_ERROR })
      } else {
        record('attach', Object.keys(attachOptions).length === 0
          ? [opts.profile, opts.dshAnchor, process.env.DSH_HOME]
          : [opts.profile, opts.dshAnchor, process.env.DSH_HOME, attachOptions])
      }
      if (opts.onQuestion || opts.onApproval) record('interaction.attach', [Boolean(opts.onQuestion), Boolean(opts.onApproval)])
      const pendingAttach = async () => {
        record('attach.waiting')
        const alive = setTimeout(() => { if (!opts.signal.aborted) record('attach.alive') }, 25)
        alive.unref()
        if (!opts.signal.aborted) await once(opts.signal, 'abort')
        clearTimeout(alive)
        record('attach.aborted')
      }
      if (process.env.FIXTURE_INTERACT === 'attach-pending') {
        await pendingAttach()
        throw Object.assign(new Error('Attach aborted'), { code: 'NATIVE_CLIENT_CLOSED' })
      }
      const lateAttach = process.env.FIXTURE_ATTACH === 'late-success' || process.env.FIXTURE_ATTACH === 'late-cleanup-error'
      if (lateAttach) {
        process.once('exit', () => record('exit.dshHome', [process.env.DSH_HOME ?? null]))
        await pendingAttach()
      }
      if (process.env.FIXTURE_ATTACH_ERROR) throw Object.assign(new Error('SDK refused attachment'), { code: process.env.FIXTURE_ATTACH_ERROR })
      if (process.env.FIXTURE_HOST === 'absent') throw Object.assign(new Error('Host unavailable'), { code: 'NATIVE_CLIENT_HOST_UNAVAILABLE' })
      const success = (method, args, value) => { record(method, args); return { kind: 'ok', value } }
      let releaseOpen
      let releaseMutation
      let closed = false
      const childCase = process.env.FIXTURE_CHILD
      let generationId = 1
      let parentId, childId
      let parentRemoved = false
      const advance = phase => {
        if (process.env.FIXTURE_CHILD_LOSS === phase) generationId++
        if (process.env.FIXTURE_CHILD_REMOVED === phase) parentRemoved = true
      }
      const childArgs = id => childCase ? [id] : []
      const readChild = (method, args, value) => {
        advance('read')
        return success(method, args, value)
      }
      const callbacks = new Set()
      let interactionListener
      const revoke = () => { for (const controller of callbacks) controller.abort() }
      function offer(fn, request, after) {
        const controller = new AbortController()
        callbacks.add(controller)
        const signal = process.env.FIXTURE_INTERACT === 'missing-signal' ? undefined : controller.signal
        Promise.resolve(fn({ ...request, signal })).then(answer => {
          record('interaction.answer', [request.sessionId, answer])
          after?.()
        }, () => record('interaction.revoked', [request.sessionId])).finally(() => callbacks.delete(controller))
        return controller
      }
      function offerInteractions(id) {
        const mode = process.env.FIXTURE_INTERACT
        if (!mode || mode === 'none') return
        const questions = [{ id: 'q', question: 'Continue?', detail: 'literal detail', header: 'Question', options: [{ label: 'Proceed' }, { label: 'Cancel' }], multiSelect: false }]
        if (mode === 'intent') questions.push(
          { id: 'permission', question: 'Permission?', options: [{ label: 'Once' }, { label: 'Deny' }, { label: 'Always' }], intent: { kind: 'approval', approve: 'Once', reject: 'Deny', always: 'Always' } },
          { id: 'plan', question: 'Plan?', options: [{ label: 'Approve' }, { label: 'Keep planning' }], intent: { kind: 'plan-review', approve: 'Approve' } },
        )
        const q = opts.onQuestion && offer(opts.onQuestion, {
          sessionId: mode === 'foreign' ? 'other' : id,
          ...(mode === 'timed' ? { callId: 'official-question', timed: true } : {}), questions,
        }, () => {
          if (process.env.FIXTURE_INTERACT_STREAM === 'loss-after-answer') interactionListener?.({kind:'stale',code:'NATIVE_CONTRIBUTION_LOST',message:'Contribution ended'})
        })
        if (opts.onApproval) offer(opts.onApproval, {
          sessionId: id, callId: 'official-approval', toolName: 'bash', reason: 'Needs permission', displayReason: { en: 'Needs permission' },
        }, () => { if (mode === 'peer-revoke') q?.abort() })
      }
      async function liveRespond(ref, signal) {
        const mode = process.env.FIXTURE_LIVE_INTERACTION
        if (mode === 'wait-input') {
          await once(process.stdin, 'data')
          process.stdin.pause()
          return { kind: 'acknowledged-unconfirmed', eventId: ref.eventId }
        }
        if (mode === 'wait-abort') {
          process.stdin.resume()
          try {
            if (!signal.aborted) await once(signal, 'abort')
            record('liveInteraction.aborted', [signal.aborted])
          } finally { process.stdin.pause() }
          return { kind: 'unknown', code: 'gateway/internal', message: 'Reply lost' }
        }
        if (mode === 'not-observed') return { kind: 'not-observed', code: 'NATIVE_INTERACTION_NOT_OBSERVED', message: 'Interaction was not observed.' }
        if (mode === 'revoked') return { kind: 'revoked', code: 'NATIVE_INTERACTION_REVOKED', message: 'Interaction was revoked.' }
        if (mode === 'rejected') return { kind: 'rejected', code: 'NATIVE_INTERACTION_REJECTED', message: 'Interaction was rejected.' }
        if (mode === 'unknown') return { kind: 'unknown', code: 'gateway/internal', message: 'Reply lost' }
        return { kind: 'acknowledged-unconfirmed', eventId: ref.eventId }
      }
      const capture = { opaque: 'not-output-data' }
      const settings = { effective: { enabled: false, allowedModels: [] }, inherited: { enabled: false, allowedModels: [] }, writable: true, revision: 2, expected: capture }
      const parts = content => content.map(part => part.type === 'text' ? part : { ...part, bytes: Array.from(part.bytes) })
      const presented = (seq, turn, callId, files) => ({ type: 'event', event: {
        type: 'deliverables/presented', seq, time: seq * 10, data: { turn, callId, files },
      } })
      const message = (seq, text) => ({ type: 'event', event: { type: 'message', seq, time: seq * 10, data: { role: 'assistant', text } } })
      const pageResult = (cursor, hasMore, records) => ({ kind: 'ok', value: { cursor, hasMore, records } })
      async function deliverableResponse(opts, signal) {
        const mode = process.env.FIXTURE_DELIVERABLES
        const firstPage = opts.beforeSeq === undefined && opts.throughSeq === undefined
        const first = [
          message(15, 'Wrote /host/out/report.md and /host/out/chart.png'),
          presented(18, 3, 'present-18', [
            { path: '/host/out/report.md', description: 'Summary report' },
            { path: '/host/out/chart.png' },
          ]),
          message(19, 'Presented two files.'),
        ]
        if (mode === 'multi') return firstPage ? pageResult(20, true, first) :
          pageResult(20, false, [presented(5, 1, 'present-5', [{ path: '/host/out/notes.txt', description: 'Earlier notes' }])])
        if (mode === 'explicit') {
          if (opts.beforeSeq === 10 && opts.throughSeq === 12 && opts.maxMessages === 20) {
            return pageResult(12, true, [presented(8, 2, 'present-8', [{ path: '/host/out/explicit.txt' }])])
          }
          if (opts.beforeSeq === 8 && opts.throughSeq === 12 && opts.maxMessages === 20) {
            return pageResult(12, false, [presented(3, 1, 'present-3', [{ path: '/host/out/explicit-old.txt' }])])
          }
          return pageResult(12, false, [])
        }
        if (mode === 'empty-more') return pageResult(20, true, [])
        if (mode === 'zero-seq') return pageResult(20, true, [message(0, 'seq zero is not an older page')])
        if (mode === 'non-progress') return pageResult(20, true, [presented(18, 3, 'present-18', [{ path: '/host/out/loop.txt' }])])
        if (mode === 'overlap') {
          const same = [presented(18, 3, 'present-18', [
            { path: '/host/out/report.md', description: 'Summary report' },
            { path: '/host/out/chart.png' },
          ])]
          return pageResult(20, firstPage, same)
        }
        if (mode === 'malformed') {
          return pageResult(20, false, [
            { type: 'event', event: { type: 'deliverables/presented', seq: 4, time: 40, data: null } },
            { type: 'event', event: { type: 'deliverables/presented', seq: 5, time: 50, data: { turn: '1', callId: 'bad-turn', files: [] } } },
            { type: 'event', event: { type: 'deliverables/presented', seq: 6, time: 60, data: { turn: 1, callId: 'bad-files', files: {} } } },
            { type: 'event', event: { type: 'deliverables/presented', seq: 7, time: 70, data: { turn: 2, callId: 'present-7', files: [
              { path: '/host/out/keep.txt', description: 'Kept' },
              { path: '' },
              { path: 42 },
              { description: 'missing path' },
              null,
              { path: '/host/out/bad-description.txt', description: 9 },
              { path: '/host/out/keep-2.txt', description: 'Kept second' },
            ] } } },
            message(8, 'Also try /host/out/text-only.md'),
          ])
        }
        if (mode === 'page1-stale') return { kind: 'stale', code: 'NATIVE_GENERATION_STALE', message: 'Deliverables history is stale.' }
        if (mode === 'page2-stale' || mode === 'page2-unavailable') {
          if (firstPage) return pageResult(20, true, first)
          return mode === 'page2-stale'
            ? { kind: 'stale', code: 'NATIVE_GENERATION_STALE', message: 'Deliverables history is stale.' }
            : { kind: 'unavailable', code: 'NATIVE_HISTORY_UNAVAILABLE', message: 'Deliverables history is unavailable.' }
        }
        if (mode === 'wait-page2') {
          if (firstPage) return pageResult(20, true, first)
          record('deliverables.waiting')
          process.stdin.resume()
          try {
            if (!signal.aborted) await once(signal, 'abort')
            record('deliverables.aborted')
            return { kind: 'unavailable', code: 'NATIVE_READ_CANCELLED', message: 'The deliverables read was cancelled.' }
          } finally { process.stdin.pause() }
        }
        return pageResult(0, false, [])
      }
      const scheduleMethod = (name, fn) => process.env.FIXTURE_SCHEDULE === 'missing'
        || process.env.FIXTURE_SCHEDULE === 'missing-' + name ? undefined : fn
      const scheduleEntry = (id = 'sched') => ({
        id, title: 'Nightly report', prompt: 'Summarize the build', scheduledAt: '2026-12-27T01:00:00.000Z',
        kind: 'daily', time: '09:00', timeZone: 'UTC',
        target: { kind: 'session', sessionId: 'one' },
        involvedSessionIds: ['one'], status: 'active', updatedAt: '2026-12-26T00:00:00.000Z',
      })
      const scheduleFailure = () => {
        const mode = process.env.FIXTURE_SCHEDULE
        if (mode === 'unavailable') return { kind: 'unavailable', code: 'NATIVE_SCHEDULE_UNAVAILABLE', message: 'Schedule service unavailable' }
        if (mode === 'unsupported') return { kind: 'unsupported', code: 'NATIVE_SCHEDULE_UNSUPPORTED', message: 'Schedule service unsupported' }
        if (mode === 'stale') return { kind: 'stale', code: 'NATIVE_GENERATION_STALE', message: 'Schedule generation expired' }
        if (mode === 'closed') return { kind: 'closed', code: 'NATIVE_CLIENT_CLOSED', message: 'Schedule client is closed' }
        if (mode === 'not-dispatched') return { kind: 'not-dispatched', code: 'NATIVE_CLIENT_CLOSED', message: 'Schedule write was not dispatched' }
        return undefined
      }
      const scheduleRead = value => scheduleFailure() ?? { kind: 'ok', value }
      const scheduleNotFound = id => ({ kind: 'rejected', code: 'schedule_not_found', message: 'Schedule not found: ' + id })
      const scheduleWait = async signal => {
        if (process.env.FIXTURE_SCHEDULE === 'wait-input') {
          await once(process.stdin, 'data')
          process.stdin.pause()
          return process.env.FIXTURE_SCHEDULE_RESULT
        }
        if (process.env.FIXTURE_SCHEDULE === 'wait-abort') {
          process.stdin.resume()
          try {
            if (!signal.aborted) await once(signal, 'abort')
            record('schedule.aborted', [signal.aborted])
          } finally { process.stdin.pause() }
          return 'unknown'
        }
        return undefined
      }
      return {
        status() {
          if (lateAttach) record('status')
          if (process.env.FIXTURE_STATUS === 'unavailable') return { kind: 'unavailable', code: 'NATIVE_CLIENT_FATAL', message: 'The authenticated Native Client transport failed.' }
          return { kind: 'ok', value: { transport: process.env.FIXTURE_TRANSPORT ?? 'connected', ...(childCase ? { generationId, sessionAccess: generationId === 1 ? 'current' : 'expired' } : {}), identity: mode === 'remote'
            ? remoteIdentity()
            : { protocol: process.env.FIXTURE_PROTOCOL ?? 'dsh-pi-tui/local/3', hostPid: 123, scopeId: 'scope', instanceId: 'instance' } } } },
        async listSessions() {
          if (process.env.FIXTURE_SEARCH_ROSTER === 'unavailable') {
            record('listSessions')
            return { kind: 'unavailable', code: 'gateway/internal', message: 'No current roster' }
          }
          return success('listSessions', [], process.env.FIXTURE_OBSERVATION === 'empty' ? [] : process.env.FIXTURE_OBSERVATION ? [
            { sessionId: 'one', title: 'Active', cwd: '/host/release', running: true, agentAvailable: true },
            { sessionId: 'two', title: 'Continued question', cwd: '/host/other', running: false, agentAvailable: true },
            { sessionId: 'three', title: 'Cold', cwd: '/host/project', running: false, agentAvailable: false },
            { sessionId: 'old', title: 'Archived', cwd: '/host/other', running: false, agentAvailable: false },
          ] : process.env.FIXTURE_SEARCH_ROSTER === 'metadata' ? [
            { sessionId: 'one', title: 'Build Release', cwd: '/host/release', running: false, agentAvailable: false },
            { sessionId: 'two', title: 'Other', cwd: '/host/other', running: false, agentAvailable: false },
            { sessionId: 'three', cwd: '/host/project', running: false, agentAvailable: false },
          ] : [{ sessionId: 'one', running: false, agentAvailable: false }])
        },
        searchSessions: process.env.FIXTURE_SEARCH === 'missing' ? undefined : async function(query, options = {}) {
          const { signal, ...rest } = options
          record('searchSessions', Object.keys(rest).length > 0 ? [query, rest, signal instanceof AbortSignal] : [query])
          if (process.env.FIXTURE_SEARCH === 'disabled') return { kind: 'unavailable', code: 'gateway/internal', message: 'Index disabled' }
          if (fixtureApiVersion === 1) return { kind: 'ok', value: { items: [{ sessionId: 'one', snippet: query }], hasMore: false } }
          const progress = process.env.FIXTURE_SEARCH_PROGRESS === undefined ? {} : { progressState: process.env.FIXTURE_SEARCH_PROGRESS }
          if (process.env.FIXTURE_SEARCH === 'unavailable-flag') return { kind: 'ok', value: { items: [], hasMore: false, available: false, complete: true, ...progress } }
          return { kind: 'ok', value: { items: [{ sessionId: 'one', snippet: query }], hasMore: false, available: true, complete: process.env.FIXTURE_SEARCH !== 'incomplete', ...progress } }
        },
        async readSessionInfo(id, options) { return readChild('readSessionInfo', childCase ? [id, options?.signal instanceof AbortSignal] : [id], { sessionId: id }) },
        async readFile(id, { signal, ...input }) {
          return success('readFile', [id, input, signal instanceof AbortSignal], { absolutePath: '/host/data.bin', version: 'official-version', bytes: 10, offset: input.range?.offset ?? 0, data: Uint8Array.of(0, 255, 128, 10), eof: false })
        },
        listFiles: process.env.FIXTURE_FILE_LIST === 'missing' ? undefined : async function(id, { signal, ...input }) {
          record('listFiles', [id, input, signal instanceof AbortSignal])
          const mode = process.env.FIXTURE_FILE_LIST
          if (mode === 'rejected') return { kind: 'rejected', code: 'workspace/path-outside', message: 'Path is outside the Host workspace' }
          if (mode === 'unavailable') return { kind: 'unavailable', code: 'NATIVE_FILE_UNAVAILABLE', message: 'Host directory listing is unavailable' }
          if (mode === 'stale') return { kind: 'stale', code: 'NATIVE_GENERATION_STALE', message: 'Host directory listing is stale' }
          return { kind: 'ok', value: { path: input.path, entries: [
            { name: 'src', type: 'directory' },
            { name: 'README.md', type: 'file', size: 42 },
            { name: 'link', type: 'other' },
          ], truncated: mode === 'truncated' } }
        },
        async readAttachment(id, ref, { signal }) {
          return success('readAttachment', [id, ref, signal instanceof AbortSignal], { attachment: ref, data: Uint8Array.of(0, 255, 128, 10) })
        },
        async readSubagentModelSettings({ signal }) {
          return success('readSubagentModelSettings', [signal instanceof AbortSignal], settings)
        },
        async setSubagentModelSettings({ expected, enabled, allowedModels }) {
          record('setSubagentModelSettings', [expected === capture, enabled, allowedModels])
          if (expected !== capture) return { kind: 'rejected', code: 'NATIVE_SETTINGS_EXPECTED_FOREIGN', message: 'Wrong capture' }
          if (process.env.FIXTURE_SETTINGS === 'conflict') return { kind: 'rejected', code: 'settings/conflict', message: 'Conflict' }
          if (process.env.FIXTURE_SETTINGS === 'unverified') return { kind: 'accepted-unverified', code: 'NATIVE_SETTINGS_READBACK_MISMATCH', message: 'Readback mismatch' }
          return { kind: 'confirmed', value: { ...settings, effective: { enabled, allowedModels }, revision: 3 } }
        },
        listMcpServers: ['missing', 'missing-list'].includes(process.env.FIXTURE_MCP) ? undefined : async function(options = {}) {
          record('listMcpServers', [options.signal instanceof AbortSignal])
          if (process.env.FIXTURE_MCP === 'unavailable') return { kind: 'unavailable', code: 'NATIVE_MCP_UNAVAILABLE', message: 'MCP manager unavailable' }
          if (process.env.FIXTURE_MCP === 'list-stale') return { kind: 'stale', code: 'NATIVE_GENERATION_STALE', message: 'MCP manager generation expired' }
          return { kind: 'ok', value: [
            { name: 'local-tools', configured: true, status: { state: 'connected', toolCount: 2, connectedAt: 10 } },
            { name: 'plugin-tools', configured: true, status: { state: 'waiting-authorization', reason: 'missing', lastError: 'Authorization required' } },
            { name: 'removed-tools', configured: false, status: { state: 'failed', reason: 'cleanup', result: { closeConfirmed: false, cleanupError: 'child did not exit' } } },
          ] }
        },
        probeMcpServer: ['missing', 'missing-probe'].includes(process.env.FIXTURE_MCP) ? undefined : async function(name, options = {}) {
          record('probeMcpServer', [name, options.signal instanceof AbortSignal])
          if (process.env.FIXTURE_MCP === 'unavailable') return { kind: 'unavailable', code: 'NATIVE_MCP_UNAVAILABLE', message: 'MCP manager unavailable' }
          if (process.env.FIXTURE_MCP === 'probe-rejected') return { kind: 'rejected', code: 'NATIVE_MCP_PROBE_REFUSED', message: 'Probe refused' }
          if (process.env.FIXTURE_MCP === 'probe-fail') return { kind: 'ok', value: { ok: false, stage: 'list', message: 'tools/list failed', durationMs: 12, closeConfirmed: false, cleanupError: 'probe connection did not close' } }
          return { kind: 'ok', value: { ok: true, serverInfo: { name: 'Fixture Server', version: '1.2.3' }, toolNames: ['alpha', 'beta'], truncated: true, durationMs: 7, closeConfirmed: true } }
        },
        restartMcpServer: ['missing', 'missing-restart'].includes(process.env.FIXTURE_MCP) ? undefined : async function(name, options = {}) {
          record('restartMcpServer', [name, options.signal instanceof AbortSignal])
          if (process.env.FIXTURE_MCP === 'unavailable') return { kind: 'unavailable', code: 'NATIVE_MCP_UNAVAILABLE', message: 'MCP manager unavailable' }
          if (process.env.FIXTURE_MCP === 'restart-rejected') return { kind: 'rejected', code: 'NATIVE_MCP_RESTART_REFUSED', message: 'Restart refused' }
          if (process.env.FIXTURE_MCP === 'restart-unknown') return { kind: 'unknown', code: 'gateway/internal', message: 'Reply lost' }
          if (process.env.FIXTURE_MCP === 'wait-input') {
            await once(process.stdin, 'data')
            process.stdin.pause()
            return process.env.FIXTURE_MCP_RESULT === 'unknown' ? { kind: 'unknown', code: 'gateway/internal', message: 'Reply lost' } : { kind: 'accepted', value: undefined }
          }
          if (process.env.FIXTURE_MCP === 'wait-abort') {
            process.stdin.resume()
            try {
              if (!options.signal.aborted) await once(options.signal, 'abort')
              record('mcp.aborted', [options.signal.aborted])
            } finally { process.stdin.pause() }
            return { kind: 'unknown', code: 'gateway/internal', message: 'Reply lost' }
          }
          return { kind: 'accepted', value: undefined }
        },
        readScheduleDeliveryLimits: scheduleMethod('readScheduleDeliveryLimits', async function(options = {}) {
          record('readScheduleDeliveryLimits', [options.signal instanceof AbortSignal])
          return scheduleRead({ newSessionIntervalSeconds: 60 })
        }),
        scheduleCatalog: scheduleMethod('scheduleCatalog', async function(options = {}) {
          record('scheduleCatalog', [options.signal instanceof AbortSignal])
          return scheduleRead(process.env.FIXTURE_SCHEDULE === 'empty' ? [] : [scheduleEntry()])
        }),
        listSchedules: scheduleMethod('listSchedules', async function(input = {}) {
          const { signal, ...options } = input
          record('listSchedules', [options, signal instanceof AbortSignal])
          const failure = scheduleFailure()
          if (failure) return failure
          const empty = process.env.FIXTURE_SCHEDULE === 'empty'
          return { kind: 'ok', value: {
            items: empty ? [] : [scheduleEntry()], shown: empty ? 0 : 1, total: empty ? 0 : 1,
            limit: options.limit ?? 50, offset: options.offset ?? 0,
          } }
        }),
        readSchedule: scheduleMethod('readSchedule', async function(id, options = {}) {
          record('readSchedule', [id, options.signal instanceof AbortSignal])
          const failure = scheduleFailure()
          if (failure) return failure
          if (process.env.FIXTURE_SCHEDULE === 'not-found') return scheduleNotFound(id)
          return { kind: 'ok', value: scheduleEntry(id) }
        }),
        readScheduleHistory: scheduleMethod('readScheduleHistory', async function(id, input = {}) {
          const { signal, ...options } = input
          record('readScheduleHistory', [id, options, signal instanceof AbortSignal])
          const failure = scheduleFailure()
          if (failure) return failure
          if (process.env.FIXTURE_SCHEDULE === 'not-found') return scheduleNotFound(id)
          return { kind: 'ok', value: {
            id,
            records: [{ scheduledAt: '2026-12-26T09:00:00.000Z', deliveredAt: '2026-12-26T09:00:01.000Z', messageId: 'message-1', targetSessionId: 'one', prompt: 'Summarize the build' }],
            earlierRecordsUnavailable: false, earlierRecordsPruned: false,
            retention: { days: 30, records: 100 }, nextBefore: 'cursor-next',
          } }
        }),
        createSchedule: scheduleMethod('createSchedule', async function(input = {}) {
          const { signal, ...payload } = input
          record('createSchedule', [payload, signal instanceof AbortSignal])
          const failure = scheduleFailure()
          if (failure) return failure
          const waited = await scheduleWait(signal)
          const outcome = waited ?? process.env.FIXTURE_SCHEDULE
          if (outcome === 'unknown') return { kind: 'unknown', code: 'gateway/internal', message: 'Reply lost' }
          if (outcome === 'rejected') return { kind: 'rejected', code: 'schedule/target-archived', message: 'Target Session is archived' }
          return { kind: 'committed', value: scheduleEntry('created') }
        }),
        editSchedule: scheduleMethod('editSchedule', async function(id, input = {}) {
          const { signal, ...payload } = input
          record('editSchedule', [id, payload, signal instanceof AbortSignal])
          const failure = scheduleFailure()
          if (failure) return failure
          const waited = await scheduleWait(signal)
          const outcome = waited ?? process.env.FIXTURE_SCHEDULE
          if (outcome === 'unknown') return { kind: 'unknown', code: 'gateway/internal', message: 'Reply lost' }
          if (outcome === 'not-found') return scheduleNotFound(id)
          if (outcome === 'conflict') return { kind: 'rejected', code: 'schedule_conflict', message: 'Schedule changed since the supplied updatedAt' }
          if (outcome === 'rejected') return { kind: 'rejected', code: 'schedule/input-invalid', message: 'Schedule patch refused' }
          return { kind: 'committed', value: scheduleEntry(id) }
        }),
        runSchedule: scheduleMethod('runSchedule', async function(id, options = {}) {
          record('runSchedule', [id, options.signal instanceof AbortSignal])
          const failure = scheduleFailure()
          if (failure) return failure
          const waited = await scheduleWait(options.signal)
          const outcome = waited ?? process.env.FIXTURE_SCHEDULE
          if (outcome === 'unknown') return { kind: 'unknown', code: 'gateway/internal', message: 'Reply lost' }
          if (outcome === 'not-found') return scheduleNotFound(id)
          if (outcome === 'pending') return { kind: 'rejected', code: 'schedule_execution_pending', message: 'Schedule execution is already pending' }
          return { kind: 'accepted', value: scheduleEntry(id) }
        }),
        async modelCatalog() { return success('modelCatalog', [], { default: { provider: 'p', model: 'm' }, routableProviders: ['p'], groups: [], failures: [] }) },
        async listPresets() { return success('listPresets', [], { presets: [{ id: 'standard' }] }) },
        async permissionCatalog() { return success('permissionCatalog', [], { options: [{ value: 'ask', name: 'Ask' }], defaultOptions: [], defaultPreset: 'ask' }) },
        async readConfiguration(id, { signal }) {
          return success('readConfiguration', [id, signal instanceof AbortSignal], process.env.FIXTURE_CONFIG === 'missing' ? {} : {
            modelSelection: { lastUsed: { provider: 'p', model: 'old' }, next: { provider: 'p', model: 'next' } },
            currentModel: { provider: 'p', model: 'old' },
            agentPreset: null, permissions: { currentValue: 'ask' }, plan: { active: false, pending: true },
          })
        },
        async readSessionPolicy(id, { signal }) {
          record('readSessionPolicy', [id, signal instanceof AbortSignal])
          if (process.env.FIXTURE_POLICY === 'cold') return { kind: 'unavailable', code: 'NATIVE_POLICY_UNAVAILABLE', message: 'No live policy' }
          return { kind: 'ok', value: { kind: 'ready', sessionId: id, approval: { state: 'ready', effective: 'ask' }, sandbox: { state: 'unavailable', reason: 'service-not-installed' } } }
        },
        async listWorkspaces() {
          advance('archive')
          if (process.env.FIXTURE_WORKSPACES === 'unavailable') {
            record('listWorkspaces')
            return { kind: 'unavailable', code: 'NATIVE_WORKSPACE_UNAVAILABLE', message: 'No current registry' }
          }
          const archivedSessionIds = process.env.FIXTURE_ARCHIVED_CREATE
            ? ['old', process.env.FIXTURE_ARCHIVED_CREATE] : ['old']
          const workspaceEnv = process.env.FIXTURE_WORKSPACE_ENV === '1'
            ? { environmentId: 'env-ws', additionalPaths: ['/host/extra-a', '/host/extra-b'] } : {}
          return success('listWorkspaces', [], { items: [{ workspaceId: 'ws', path: '/host/project', title: process.env.FIXTURE_SEARCH_ROSTER === 'metadata' ? 'Project Cabinet' : 'Project', sessionIds: process.env.FIXTURE_OBSERVATION ? ['two', 'old', 'one'] : ['one'], ...workspaceEnv }], archivedSessionIds, pinnedSessionIds: ['one'] })
        },
        async createWorkspace(path) {
          record('createWorkspace', [path])
          if (process.env.FIXTURE_WORKSPACE === 'unknown') return { kind: 'unknown', code: 'gateway/internal', message: 'Reply lost' }
          if (process.env.FIXTURE_WORKSPACE === 'rejected') return { kind: 'rejected', code: 'workspace/path-invalid', message: 'Invalid path' }
          const workspaceEnv = process.env.FIXTURE_WORKSPACE_ENV === '1' ? { environmentId: 'env-ws' } : {}
          return { kind: 'committed', value: { workspace: { workspaceId: 'ws', path, title: 'Project', ...workspaceEnv }, created: process.env.FIXTURE_WORKSPACE !== 'existing' } }
        },
        ...(fixtureApiVersion === 1 && process.env.FIXTURE_WORKSPACE_ENV_METHODS !== 'force-present'
          || ['missing', 'missing-update'].includes(process.env.FIXTURE_WORKSPACE_ENV_METHODS) ? {} : {
          async updateWorkspaceEnvironment(environmentId, resources) {
            record('updateWorkspaceEnvironment', [environmentId, resources])
            const mode = process.env.FIXTURE_WORKSPACE_ENV_RESULT
            if (mode === 'rejected') return { kind: 'rejected', code: 'workspace/environment-invalid', message: 'Environment update refused' }
            if (mode === 'unknown') return { kind: 'unknown', code: 'gateway/internal', message: 'Reply lost' }
            if (mode === 'unavailable') return { kind: 'unavailable', code: 'NATIVE_WORKSPACE_UNAVAILABLE', message: 'Environment unavailable' }
            return { kind: 'committed', value: { environmentId, resources } }
          },
        }),
        ...(fixtureApiVersion === 1 && process.env.FIXTURE_WORKSPACE_ENV_METHODS !== 'force-present'
          || ['missing', 'missing-check'].includes(process.env.FIXTURE_WORKSPACE_ENV_METHODS) ? {} : {
          async checkWorkspaceEnvironmentResources(resources, { signal } = {}) {
            record('checkWorkspaceEnvironmentResources', [resources, signal instanceof AbortSignal])
            const mode = process.env.FIXTURE_WORKSPACE_ENV_RESULT
            if (mode === 'rejected') return { kind: 'rejected', code: 'workspace/environment-invalid', message: 'Environment check refused' }
            if (mode === 'unknown') return { kind: 'unknown', code: 'gateway/internal', message: 'Reply lost' }
            if (mode === 'unavailable') return { kind: 'unavailable', code: 'NATIVE_WORKSPACE_UNAVAILABLE', message: 'Environment unavailable' }
            return { kind: 'ok', value: { unavailable: resources.filter(resource => resource.path === '.' || resource.path.includes('missing')) } }
          },
        }),
        async createSession(input) {
          record('createSession', [input])
          if (process.env.FIXTURE_CREATE === 'rejected-after-input') {
            await once(process.stdin, 'data')
            process.stdin.pause()
            return { kind: 'rejected', code: 'session/id-conflict', message: 'Session id already exists' }
          }
          if (process.env.FIXTURE_CREATE === 'partial') return { kind: 'published-with-error', sessionId: 'published', requestedSessionId: 'requested', code: 'session/workspace-attach-failed', message: 'Attachment failed' }
          if (process.env.FIXTURE_CREATE === 'unknown') return { kind: 'unknown', requestedSessionId: 'requested', code: 'gateway/internal', message: 'Reply lost' }
          if (process.env.FIXTURE_CREATE === 'rejected') return { kind: 'rejected', code: 'session/id-conflict', message: 'Session id already exists' }
          if (process.env.FIXTURE_CREATE === 'throw') throw new Error('Session creation failed')
          return { kind: 'committed', value: { sessionId: process.env.FIXTURE_CREATE_ID ?? 'created' } }
        },
        forkSession: process.env.FIXTURE_FORK === 'missing' ? undefined : async function(id, { signal, ...options } = {}) {
          record('forkSession', [id, options, signal instanceof AbortSignal])
          const mode = process.env.FIXTURE_FORK
          const partial = { kind: 'published-with-error', sessionId: 'forked-partial', workspaceId: 'ws-partial', code: 'session/fork-workspace-attach-failed', message: 'Forked Session published without a Workspace attachment' }
          if (mode === 'wait-input') {
            await once(process.stdin, 'data')
            process.stdin.pause()
            return process.env.FIXTURE_FORK_RESULT === 'partial' ? partial : { kind: 'committed', value: { sessionId: 'forked' } }
          }
          if (mode === 'wait-abort') {
            process.stdin.resume()
            try {
              if (!signal.aborted) await once(signal, 'abort')
              record('fork.aborted', [signal.aborted])
            } finally { process.stdin.pause() }
            return { kind: 'unknown', code: 'gateway/internal', message: 'Reply lost' }
          }
          if (mode === 'partial') return partial
          if (mode === 'unknown') return { kind: 'unknown', code: 'gateway/internal', message: 'Reply lost' }
          if (mode === 'rejected') return { kind: 'rejected', code: 'session/not-found', message: 'Not found' }
          return { kind: 'committed', value: { sessionId: 'forked' } }
        },
        async setSessionArchived(id, archived) {
          record('setSessionArchived', [id, archived])
          if (process.env.FIXTURE_ARCHIVE === 'active') return { kind: 'rejected', code: 'workspace/session-active', message: 'Active Session' }
          return { kind: 'committed', value: { archivedSessionIds: archived ? [id] : [] } }
        },
        async readSessionState(id, options) {
          if (childCase) return readChild('readSessionState', [id, options?.signal instanceof AbortSignal], { active: true, running: true, queue: [], cursor: 12, pendingInput: [] })
          if (process.env.FIXTURE_OBSERVATION) {
            record('readSessionState', [id, options?.signal instanceof AbortSignal])
            if (process.env.FIXTURE_OBSERVATION === 'partial' && id === 'old') return { kind: 'stale', code: 'NATIVE_GENERATION_STALE', message: 'Lost sample' }
            if (process.env.FIXTURE_OBSERVATION === 'throw' && id === 'old') throw Object.assign(new Error('Read failed'), { code: 'FIXTURE_READ_FAILED' })
            if (process.env.FIXTURE_OBSERVATION === 'abort' && id === 'two') {
              process.stdin.resume()
              try {
                record('attention.waiting')
                if (!options.signal.aborted) await once(options.signal, 'abort')
                return { kind: 'unavailable', code: 'NATIVE_READ_CANCELLED', message: 'Read cancelled' }
              } finally { process.stdin.pause() }
            }
            return { kind: 'ok', value: { active: id === 'one' || id === 'two', running: id === 'one', cursor: 12, queue: null, pendingInput: id === 'one' ? ['approval', 'other'] : id === 'two' ? ['question'] : [] } }
          }
          const mode = process.env.FIXTURE_QUEUE_STATE
          if (mode === 'unavailable') {
            record('readSessionState', [id])
            return { kind: 'unavailable', code: 'NATIVE_SESSION_STATE_UNAVAILABLE', message: 'No current state' }
          }
          const queue = !mode ? null : mode === 'missing' ? [] : [{
            id: 'inbox-item', placement: mode === 'steering' ? 'steering' : 'queued',
            content: [{ type: 'text', text: 'original' }, ...(mode === 'attachment' ? [{ type: 'image', attachment: { attachmentId: 'existing' } }] : [])],
          }]
          return success('readSessionState', [id], { active: Boolean(mode), running: Boolean(mode), queue, cursor: 12, pendingInput: [] })
        },
        observeJobs(id, listener) {
          record('observeJobs', [id])
          if (process.env.FIXTURE_JOBS === 'stale') listener({ kind: 'stale', code: 'NATIVE_GENERATION_STALE', message: 'No current roster' })
          else listener({ kind: 'ok', value: [{ id: 'job', kind: 'shell', label: 'work', status: 'running', startedAt: 1 }] })
          return () => record('jobs.unsubscribe')
        },
        async *followJob(id, jobId, { from, signal }) {
          record('followJob', [id, jobId, from ?? null, signal instanceof AbortSignal])
          const job = { id: jobId, kind: 'shell', label: 'work', status: 'running', startedAt: 1, output: { earliest: 4, total: 8 } }
          try {
            yield { kind: 'ok', value: { type: 'opened', job, from: from ?? 0 } }
            yield { kind: 'ok', value: { type: 'output', chunks: [{ at: 4, text: 'test', gapBefore: true }], next: 8, lossy: true } }
            if (process.env.FIXTURE_JOB_FOLLOW === 'wait-abort') {
              process.stdin.resume()
              try {
                const aborted = signal.aborted ? Promise.resolve() : once(signal, 'abort')
                record('job.waiting')
                await aborted
                record('job.aborted', [signal.aborted])
              } finally {
                process.stdin.pause()
              }
              yield { kind: 'unavailable', code: 'NATIVE_READ_CANCELLED', message: 'The read was cancelled by the caller.' }
              return
            }
            if (process.env.FIXTURE_JOB_FOLLOW === 'stale') yield { kind: 'stale', code: 'NATIVE_GENERATION_STALE', message: 'Lost stream' }
            else yield { kind: 'ok', value: { type: 'status', job: { ...job, status: 'completed', finishedAt: 2 } } }
          } finally { record('job.return') }
        },
        async stopJob(id, jobId) {
          record('stopJob', [id, jobId])
          return { kind: 'accepted', value: { outcome: 'requested' } }
        },
        async readSession(id, { signal, ...opts }) {
          if (process.env.FIXTURE_DELIVERABLES) {
            if (childCase) advance('read')
            record('readSession', [id, opts, signal instanceof AbortSignal])
            return await deliverableResponse(opts, signal)
          }
          if (process.env.FIXTURE_COMPACT) {
            const value = { cursor: 12, records: compactRecordSets[process.env.FIXTURE_COMPACT] ?? [], hasMore: true }
            const args = [id, opts, signal instanceof AbortSignal]
            if (childCase) return readChild('readSession', args, value)
            record('readSession', args)
            return { kind: 'ok', value }
          }
          return readChild('readSession', [id, opts, signal instanceof AbortSignal], { cursor: 12, records: [], hasMore: true })
        },
        async waitSession(id, { signal, ...opts }) {
          record('waitSession', [id, opts, signal instanceof AbortSignal])
          if (waitPlan !== undefined && waitPlan[id] !== undefined) return await runWaitPlan(waitPlan[id], signal)
          if (process.env.FIXTURE_WAIT_FAILURE) return waitFailure(process.env.FIXTURE_WAIT_FAILURE)
          return waitOk(process.env.FIXTURE_WAIT ?? 'idle')
        },
        async resolvePrompt(id, requestId, { signal, ...opts }) {
          record('resolvePrompt', [id, requestId, opts, signal instanceof AbortSignal])
          return process.env.FIXTURE_RESOLVE === 'unknown'
            ? { kind: 'unknown', code: 'NATIVE_PROMPT_NOT_OBSERVED', message: 'Not observed', requestId }
            : { kind: 'accepted', requestId, value: { source: 'inbox-insertion', requestId, messageId: 'msg', target: 'next-turn', seq: 3 } }
        },
        async openSession(id, scope) {
          record('openSession', scope === undefined ? [id] : [id, scope])
          if (Array.isArray(scope?.mcpServers) && !scope.mcpServers.every(server => server && typeof server === 'object' && !Array.isArray(server)
            && typeof server.name === 'string' && server.name.trim() !== ''
            && (server.type === 'http'
              ? typeof server.url === 'string' && server.url.trim() !== '' && Array.isArray(server.headers)
                && server.headers.every(entry => entry && typeof entry === 'object' && typeof entry.name === 'string' && typeof entry.value === 'string')
              : server.type === undefined && typeof server.command === 'string' && server.command.trim() !== ''
                && Array.isArray(server.args) && server.args.every(arg => typeof arg === 'string')
                && Array.isArray(server.env) && server.env.every(entry => entry && typeof entry === 'object' && typeof entry.name === 'string' && typeof entry.value === 'string')))) {
            throw Object.assign(new Error('secret-sentinel'), { code: 'NATIVE_CLIENT_INVALID_INPUT' })
          }
          if (process.env.FIXTURE_SCOPE === 'invalid') throw Object.assign(new Error('secret-sentinel'), { code: 'NATIVE_CLIENT_INVALID_INPUT' })
          if (process.env.FIXTURE_SCOPE === 'unknown-on-close') {
            await new Promise(resolve => { releaseOpen = resolve })
            return { kind: 'unknown', code: 'NATIVE_CONTRIBUTION_UNKNOWN', message: 'secret-sentinel', requestedSessionId: id }
          }
          if (process.env.FIXTURE_SCOPE === 'failed') return { kind: 'unavailable', code: 'NATIVE_CONTRIBUTION_START_FAILED', message: 'secret-sentinel' }
          if (childCase && id === childId) {
            advance('child-open')
            if (childCase === 'cold-refusal') return { kind: 'unavailable', code: 'NATIVE_SESSION_OPEN_FAILED', message: 'Child is not openable' }
          }
          if (process.env.FIXTURE_OPEN === 'rejected') return { kind: 'rejected', code: 'session/not-found', message: 'Not found' }
          if (process.env.FIXTURE_OPEN === 'pending') {
            process.stdin.resume()
            await new Promise(resolve => { releaseOpen = resolve })
            process.stdin.pause()
            record('open.settled')
            return { kind: 'closed', code: 'NATIVE_CLIENT_CLOSED', message: 'Client closed during open' }
          }
          offerInteractions(id)
          return { kind: 'ok', value: {
            snapshot() {
              if (process.env.FIXTURE_SNAPSHOT === 'stale') {
                record('snapshot')
                return { kind: 'stale', code: 'NATIVE_GENERATION_STALE', message: 'Generation expired' }
              }
              return success('snapshot', childArgs(id), {
                sessionId: id, pendingSubmissions: [{ requestId: 'queued', placement: 'queued', time: 1, text: 'queued text', attachments: [] }],
                running: true, subagent: childCase && id === childId ? {
                  parentSessionId: childCase === 'wrong-binding' ? 'different-parent' : parentId,
                  childSessionId: id, mode: 'continuable',
                } : null, removed: parentRemoved && id === parentId, openState: 'open', openError: null,
                historyWasPartial: true, blank: false, lastAgentError: null, awaitingFirstTurn: false,
                projections: process.env.FIXTURE_SNAPSHOT === 'loading' ? { state: 'unavailable', reason: 'loading' } : {
                  state: 'current', tokenUsage: { uncachedInputTokens: 10, outputTokens: 2, cacheReadTokens: 0, cacheWriteTokens: 0 },
                  contextPressure: { pressureTokens: 12, contextWindow: 1000 },
                  userQuestions: { active: [{ callId: 'question-call', questions: [{ id: 'q', question: 'Proceed?' }], state: 'continued' }], settled: [] },
                  inbox: { 'next-turn': [], 'next-step': [] },
                },
              })
            },
            async rename(title) {
              record('rename', [title])
              if (process.env.FIXTURE_RENAME === 'pending') {
                process.stdin.resume()
                await new Promise(resolve => { releaseMutation = resolve })
                process.stdin.pause()
                record('rename.settled')
                return { kind: 'unknown', code: 'gateway/internal', message: 'Reply lost' }
              }
              if (process.env.FIXTURE_RENAME === 'wait-input') {
                await once(process.stdin, 'data')
                process.stdin.pause()
              }
              const mode = process.env.FIXTURE_RENAME === 'wait-input' ? process.env.FIXTURE_RENAME_RESULT : process.env.FIXTURE_RENAME
              if (mode === 'rejected') return { kind: 'rejected', code: 'session/not-found', message: 'Not found' }
              if (mode === 'unavailable') return { kind: 'unavailable', code: 'NATIVE_SESSION_UNAVAILABLE', message: 'Rename unavailable' }
              if (mode === 'unknown') return { kind: 'unknown', code: 'gateway/internal', message: 'Reply lost' }
              if (mode === 'throw') throw new Error('Rename failed')
              if (mode === 'normalize') return { kind: 'committed', value: { title: 'Normalized title', seq: 9 } }
              return { kind: 'committed', value: { title, seq: 4 } }
            },
            async commands() { return success('commands', [], [{ definitionId: 'official', name: 'inspect', description: 'Inspect', input: { hint: 'value', attachments: true } }]) },
            async skills() { return success('skills', [], [{ name: 'helpful', description: 'Helpful', modelInvocable: true }]) },
            async command({ line, attachments, signal }) {
              record('command', [line, parts(attachments ?? []), signal instanceof AbortSignal])
              if (attachments?.some(part => part.type === 'image' && !['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(part.mediaType))) {
                throw Object.assign(new Error('Unsupported image mediaType'), { code: 'NATIVE_CLIENT_INVALID_INPUT' })
              }
              if (process.env.FIXTURE_COMMAND === 'missing') return { kind: 'not-matched' }
              if (process.env.FIXTURE_COMMAND === 'unknown') return { kind: 'unknown', code: 'gateway/internal', message: 'Reply lost' }
              if (process.env.FIXTURE_COMMAND === 'error') return { kind: 'completed', commandId: 'official-command', result: { kind: 'error', text: 'Handler failed' } }
              return { kind: 'completed', commandId: 'official-command', result: { kind: 'success', text: 'Done' } }
            },
            async selectModel(input) { record('selectModel', [input]); return { kind: 'committed', value: input } },
            async selectPreset(id) { record('selectPreset', [id]); return { kind: 'committed', value: id } },
            async selectPermissionPreset(id) {
              record('selectPermissionPreset', [id])
              return process.env.FIXTURE_PERMISSION === 'unknown'
                ? { kind: 'unknown', commandId: 'official-command', code: 'NATIVE_CONFIG_READBACK_FAILED', message: 'Readback failed' }
                : { kind: 'committed', value: { currentValue: id } }
            },
            async selectPlanMode(active) { record('selectPlanMode', [active]); return { kind: 'committed', value: { active: !active, pending: true } } },
            async updateQueue(item, action) {
              record('updateQueue', [item, action])
              return process.env.FIXTURE_QUEUE === 'unknown'
                ? { kind: 'unknown', code: 'gateway/internal', message: 'Reply lost' }
                : { kind: 'accepted', value: undefined }
            },
            ...(process.env.FIXTURE_RESUME_QUEUE === 'missing' || fixtureApiVersion === 1 ? {} : {
              async resumeQueue() {
                record('resumeQueue', [])
                const mode = process.env.FIXTURE_RESUME_QUEUE
                if (mode === 'rejected') return { kind: 'rejected', code: 'session/agent-busy', message: 'Agent is busy' }
                if (mode === 'unknown') return { kind: 'unknown', code: 'gateway/internal', message: 'Reply lost' }
                return { kind: 'accepted', value: undefined }
              },
            }),
            observeSubagents(listener) {
              record('observeSubagents', childArgs(id))
              if (childCase) {
                parentId = id
                childId = childCase === 'archived' ? 'old' : 'child'
                if (childCase === 'pending') {
                  process.stdin.resume()
                  return () => { process.stdin.pause(); record('subagents.unsubscribe', [id]) }
                }
                if (childCase === 'stale') listener({ kind: 'stale', code: 'NATIVE_GENERATION_STALE', message: 'Lost generation' })
                else if (childCase === 'unavailable') listener({ kind: 'unavailable', code: 'NATIVE_SUBAGENTS_UNAVAILABLE', message: 'Unavailable' })
                else listener({ kind: 'ok', value: {
                  parentSessionId: childCase === 'wrong-root' ? 'different-parent' : id,
                  parentAvailable: childCase !== 'parent-unavailable',
                  descendants: childCase === 'missing' ? [] : [{
                    ...(childCase === 'diagnostic' ? { kind: 'diagnostic', reason: 'unavailable' } : {
                      kind: 'child', mode: ['external', 'one-shot'].includes(childCase) ? childCase : 'continuable',
                      activity: 'inactive', hasChildren: false,
                    }),
                    id: childId, parentId: childCase === 'wrong-parent' ? 'different-parent' : id, depth: childCase === 'nested' ? 2 : 1,
                  }],
                } })
                advance('discovery')
                return () => record('subagents.unsubscribe', [id])
              }
              const snapshot = { parentSessionId: id, parentAvailable: true, descendants: [{ kind: 'child', id: 'child', mode: 'continuable', activity: 'running', hasChildren: false, parentId: id, depth: 1 }] }
              const mode = process.env.FIXTURE_SUBAGENTS
              if (mode === 'mixed' || mode === 'parent-unavailable') {
                listener({ kind: 'ok', value: {
                  parentSessionId: id,
                  parentAvailable: mode !== 'parent-unavailable',
                  descendants: [
                    { kind: 'child', id: 'running-child', mode: 'continuable', activity: 'running', hasChildren: false, parentId: id, depth: 1 },
                    { kind: 'child', id: 'inactive-child', mode: 'continuable', activity: 'inactive', hasChildren: false, parentId: id, depth: 1 },
                    { kind: 'diagnostic', id: 'diagnostic-child', reason: 'unavailable', parentId: id, depth: 1 },
                  ],
                } })
                return () => record('subagents.unsubscribe')
              }
              if (mode === 'stale') {
                listener({ kind: 'stale', code: 'NATIVE_GENERATION_STALE', message: 'Lost generation' })
                return () => record('subagents.unsubscribe')
              }
              listener({ kind: 'ok', value: snapshot })
              if (mode === 'follow') {
                listener({ kind: 'ok', value: { ...snapshot, descendants: [{ ...snapshot.descendants[0], activity: 'inactive' }] } })
                listener({ kind: 'stale', code: 'NATIVE_GENERATION_STALE', message: 'Lost generation' })
              }
              return () => record('subagents.unsubscribe')
            },
            async cancel() {
              record('cancel', childArgs(id))
              advance('cancel')
              if (childCase === 'cancel-unknown') return { kind: 'unknown', code: 'NATIVE_CANCEL_UNKNOWN', message: 'Reply lost' }
              return { kind: 'accepted', value: undefined }
            },
            async prompt({ content, mode, signal, onRequestId }) {
              if (content.some(part => part.type === 'image' && !['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(part.mediaType))) {
                throw Object.assign(new Error('Unsupported image mediaType'), { code: 'NATIVE_CLIENT_INVALID_INPUT' })
              }
              onRequestId('official-request')
              record('prompt', [...childArgs(id), parts(content), mode, signal instanceof AbortSignal])
              advance('prompt')
              if (process.env.FIXTURE_PROMPT === 'wait-input') {
                await once(process.stdin, 'data')
                process.stdin.pause()
              }
              if (['wait-abort', 'reject-on-abort'].includes(process.env.FIXTURE_PROMPT)) {
                process.stdin.resume()
                if (!signal.aborted) await once(signal, 'abort')
                process.stdin.pause()
                record('prompt.aborted')
                if (process.env.FIXTURE_PROMPT === 'reject-on-abort') return { kind: 'rejected', code: 'session/prompt-rejected', message: 'Official refusal', requestId: 'official-request' }
                return { kind: 'unknown', code: 'gateway/internal', message: 'Reply lost', requestId: 'official-request' }
              }
              if (process.env.FIXTURE_PROMPT === 'throw') throw new Error('Reply lost')
              if (process.env.FIXTURE_PROMPT === 'unknown') return { kind: 'unknown', code: 'gateway/internal', message: 'Reply lost', requestId: 'official-request' }
              return { kind: 'accepted', requestId: 'official-request' }
            },
            subscribe(listener) {
              record('subscribe')
              if (process.env.FIXTURE_INTERACT) {
                interactionListener = listener
                if (process.env.FIXTURE_INTERACT_STREAM === 'stale') listener({ kind: 'stale', code: 'NATIVE_GENERATION_STALE', message: 'Generation expired' })
                else if (process.env.FIXTURE_INTERACT_STREAM === 'removed') listener({ kind: 'ok', value: { sessionId: id, snapshot: { sessionId: id, running: false, removed: true, openState: 'closed' }, window: { change: { kind: 'baseline' }, revision: 1, entries: [], hasMore: false } } })
                else listener({ kind: 'ok', value: { sessionId: id, snapshot: { sessionId: id, running: false, removed: false, openState: 'open' }, window: { change: { kind: 'baseline' }, revision: 1, entries: [], hasMore: false } } })
                return () => { interactionListener = undefined; record('unsubscribe') }
              }
              if (process.env.FIXTURE_FOLLOW === 'early-failure') listener({ kind: 'stale', code: 'NATIVE_GENERATION_STALE', message: 'Generation expired' })
              else {
                const snapshot = { sessionId: id, running: true, openState: 'open', removed: false }
                const entry = { type: 'event', event: { type: 'message', seq: 3, data: {} } }
                for (const [change, revision, entries] of [
                  [{ kind: 'baseline' }, 1, []],
                  [{ kind: 'state' }, 1, []],
                  [{ kind: 'append', entries: [entry] }, 2, [entry]],
                  [{ kind: 'settle-assistant', attemptId: 'attempt', entry }, 3, [entry]],
                ]) listener({ kind: 'ok', value: { sessionId: id, snapshot, window: { change, revision, entries, hasMore: false } } })
                listener({ kind: 'stale', code: 'NATIVE_GENERATION_STALE', message: 'Generation expired' })
              }
              return () => record('unsubscribe')
            },
            ...(process.env.FIXTURE_LIVE_INTERACTION === 'missing' ? {} : {
              async readPendingInteractions(options = {}) {
                record('readPendingInteractions', [id, options.waitMs ?? null, options.signal instanceof AbortSignal])
                if (process.env.FIXTURE_LIVE_INTERACTION === 'read-stale') {
                  return { kind: 'stale', code: 'NATIVE_GENERATION_STALE', message: 'Live interaction observation is stale.' }
                }
                return { kind: 'ok', value: { completeness: 'observed-only', interactions: [
                  { ref: { scopeId: 'scope', instanceId: 'instance', sessionId: id, kind: 'question', eventId: 'event-question', callId: 'call-question' }, timed: false,
                    questions: [{ id: 'q', question: 'Continue?', detail: 'literal detail', header: 'Question', options: [{ label: 'Proceed' }, { label: 'Cancel' }], multiSelect: false }] },
                  { ref: { scopeId: 'scope', instanceId: 'instance', sessionId: id, kind: 'approval', eventId: 'event-approval' }, toolName: 'bash', reason: 'Needs permission' },
                ] } }
              },
              async answerQuestion(ref, answer, options = {}) {
                record('answerQuestion', [ref, answer, options.signal instanceof AbortSignal])
                return await liveRespond(ref, options.signal)
              },
              async respondApproval(ref, decision, options = {}) {
                record('respondApproval', [ref, decision, options.signal instanceof AbortSignal])
                return await liveRespond(ref, options.signal)
              },
            }),
            async close() { record('session.close', childArgs(id)); revoke(); if (process.env.FIXTURE_SCOPE === 'cleanup-error') throw new Error('secret-sentinel') },
          } }
        },
        async close() {
          if (lateAttach) record('close.attempt', [process.env.DSH_HOME ?? null])
          if (closed) return
          closed = true
          record('close')
          revoke()
          releaseOpen?.()
          releaseMutation?.()
          if (process.env.FIXTURE_ATTACH === 'late-cleanup-error') throw new Error('secret-sentinel')
        },
      }
    }
    ${localAttachExport}async function attachNativeClient(opts) { return await attachNativeClientImplementation(opts, 'local') }
    ${remoteAttachSource}
    ${remoteLoginSource}
    ${remoteLogoutSource}
  `)
  const config = join(root, 'config.toml')
  writeFileSync(config, `profile = ${JSON.stringify(profile)}\ndsh_home = ${JSON.stringify(dshHome)}\ndsh_anchor = ${JSON.stringify(anchor)}\n`)
  const env = { ...process.env, XDG_CONFIG_HOME: join(root, 'xdg'), DSH_HOME: undefined, DSH_PI_CTL_PROFILE: undefined }
  function commandEnv(extra) {
    const merged = process.platform === 'win32'
      ? Object.fromEntries([...Object.entries(env), ...Object.entries(extra)].map(([key, value]) => [key.toUpperCase(), value]))
      : { ...env, ...extra }
    for (const key of Object.keys(merged)) if (merged[key] === undefined) delete merged[key]
    return merged
  }
  function run(args, extra = {}, input) {
    const result = spawnSync(process.execPath, [resolve('dist/cli.js'), ...args], { env: commandEnv(extra), encoding: 'utf8', timeout: 15_000, input })
    if (result.error) throw result.error
    return result
  }
  function calls() {
    try { return readFileSync(trace, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse) }
    catch (error) { if (error.code === 'ENOENT') return []; throw error }
  }
  return { root, profile, profileDir, sdkDir, dshHome, anchor, config, env, trace, run, start, calls, interrupt: (child, signal = 'SIGINT') => process.platform === 'win32' ? child.send(signal) : child.kill(signal), close: () => rmSync(root, { recursive: true, force: true }) }
}
