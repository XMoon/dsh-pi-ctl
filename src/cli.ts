#!/usr/bin/env node
import { Command, CommanderError, Option } from 'commander'
import { readFileSync } from 'node:fs'
import { addAbortSignal } from 'node:stream'
import { text as streamText } from 'node:stream/consumers'
import type { NativeClient, NativeClientStatus, NativeSession, NativeHistoryOptions } from '@xmoon76/dsh-pi-tui/native-client'
import { loadConfig, type GlobalOptions } from './config.js'
import { discover, type Discovery } from './discovery.js'
import { withClient, withSession, requireMethod } from './client.js'
import { errorExit, errorResult, exitFor, formatResult, type Result } from './output.js'
import { inputError, codeOf, messageOf } from './errors.js'
import { followSession } from './follow.js'

const version = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version as string
const program = new Command()
const controller = new AbortController()
let interrupted: number | undefined
let outputFailure: Error | undefined
let cleanupFailed = false
let streaming = false
let resultExit = 0
let finalResult: Result | undefined

function interrupt(code: number): void {
  interrupted ??= code
  controller.abort()
}
const onInterrupt = () => interrupt(130)
const onTerminate = () => interrupt(143)
const onOutputError = (error: Error) => { outputFailure = error; controller.abort() }

function cleanupFailure(error: unknown): void {
  cleanupFailed = true
  process.stderr.write('Client cleanup failed: ' + JSON.stringify(errorResult(error)) + '\n')
}

function output(result: Result): void {
  finalResult = result
  resultExit = exitFor(result)
  if (!outputFailure) {
    if (streaming) process.stdout.write(JSON.stringify({ type: result.kind === 'ok' ? 'end' : 'error', result }) + '\n')
    else process.stdout.write(formatResult(result, Boolean(program.opts<GlobalOptions>().json)))
  }
}

type Action = (client: NativeClient, status: NativeClientStatus, discovery: Discovery) => Promise<Result>
async function runCommand(action: Action, diagnostic = false): Promise<void> {
  const config = loadConfig(program.opts<GlobalOptions>())
  const found = await discover(config)
  const facts = {
    profile: found.profile, dshHome: found.dshHome, profileDir: found.profileDir,
    configPath: config.configPath, dshAnchor: found.dshAnchor, dshVersion: found.dshVersion,
    sdkEntry: found.sdkEntry, sdkVersion: found.sdkVersion, apiVersion: found.apiVersion,
  }
  try {
    const result = await withClient(found, controller.signal, (client, status) => action(client, status, found), cleanupFailure)
    output(diagnostic ? { ...result, value: { ...facts, host: result.value } } : result)
    if (diagnostic) resultExit = exitFor(result)
  } catch (error) {
    if (!diagnostic) throw error
    output({ ...errorResult(error), value: facts })
    resultExit = errorExit(error)
  }
}

program
  .name('dsh-pi-ctl')
  .description('Manage an existing local DeepSeek Harness PiTUI daemon')
  .version(version)
  .option('--profile <name>', 'DSH Profile to use')
  .option('--dsh-home <path>', 'DSH home override')
  .option('--config <path>', 'TOML configuration file')
  .option('--json', 'Emit machine-readable JSON')
  .exitOverride()

program.command('doctor').description('Check configuration, installed SDK and running Host')
  .action(async () => runCommand(async (_client, status) => ({ kind: 'ok', value: status }), true))
const host = program.command('host').description('Inspect the existing Host')
host.command('status').description('Read authenticated Host status')
  .action(async () => runCommand(async (_client, status) => ({ kind: 'ok', value: status })))

const signal = controller.signal
function integer(min: number): (value: string) => number {
  return value => {
    const parsed = Number(value)
    if (!/^-?\d+$/.test(value) || !Number.isSafeInteger(parsed) || parsed < min) {
      throw inputError(`Expected an integer >= ${min}, got ${JSON.stringify(value)}`)
    }
    return parsed
  }
}
function nonempty(value: string, name: string): string {
  if (!value.trim()) throw inputError(`${name} must not be empty`)
  return value
}
function readOptions<T extends object>(options: T): T & { signal: AbortSignal } {
  return { ...options, signal }
}

async function owned(client: NativeClient, id: string, action: (session: NativeSession) => Promise<Result>): Promise<Result> {
  requireMethod(client, 'openSession')
  if (signal.aborted) return { kind: 'not-dispatched', code: 'CTL_INTERRUPTED', message: 'Interrupted before opening the Session.' }
  // openSession has no caller signal. Closing our root on interruption releases
  // an in-flight open; no Host work is cancelled. Join its normal settlement.
  let closing: Promise<void> | undefined
  const abortOpen = () => { closing = client.close().catch(cleanupFailure) }
  signal.addEventListener('abort', abortOpen, { once: true })
  let opened
  try { opened = await client.openSession(id) }
  finally {
    signal.removeEventListener('abort', abortOpen)
    await closing
  }
  if (opened.kind !== 'ok') return opened
  return await withSession(opened.value, action, cleanupFailure)
}

const session = program.command('session').description('Read, send to, or observe an existing Session')
session.command('list').description('List Sessions in Host order')
  .action(async () => runCommand(async client => {
    requireMethod(client, 'listSessions')
    return client.listSessions({ signal })
  }))
session.command('search <query>').description('Search message content through the Host index')
  .action(async (query: string) => {
    nonempty(query, 'query')
    await runCommand(async client => {
      requireMethod(client, 'searchSessions')
      return client.searchSessions(query, { signal })
    })
  })
session.command('info <id>').description('Read passive Session metadata')
  .action(async (id: string) => {
    nonempty(id, 'Session id')
    await runCommand(async client => {
      requireMethod(client, 'readSessionInfo')
      return client.readSessionInfo(id, { signal })
    })
  })
session.command('status <id>').description('Read passive Session state and queue')
  .action(async (id: string) => {
    nonempty(id, 'Session id')
    await runCommand(async client => {
      requireMethod(client, 'readSessionState')
      return client.readSessionState(id, { signal })
    })
  })
session.command('read <id>').description('Read a passive history page')
  .option('--before-seq <n>', 'Exclusive earlier sequence', integer(0))
  .option('--through-seq <n>', 'Fixed inclusive history cut', integer(-1))
  .option('--max-messages <n>', 'Page message bound', integer(1))
  .option('--min-messages <n>', 'Turn window minimum messages', integer(1))
  .option('--min-turns <n>', 'Turn window minimum turns', integer(1))
  .action(async (id: string, opts: { beforeSeq?: number; throughSeq?: number; maxMessages?: number; minMessages?: number; minTurns?: number }) => {
    nonempty(id, 'Session id')
    const { minMessages, minTurns, ...page } = opts
    if ((minMessages === undefined) !== (minTurns === undefined)) throw inputError('--min-messages and --min-turns must be provided together')
    if (minMessages !== undefined && minMessages > (page.maxMessages ?? 50)) throw inputError('--min-messages exceeds the page message bound')
    const options: NativeHistoryOptions = { ...page, ...(minMessages === undefined || minTurns === undefined ? {} : { turnWindow: { minMessages, minTurns } }) }
    await runCommand(async client => {
      requireMethod(client, 'readSession')
      return client.readSession(id, readOptions(options))
    })
  })
session.command('wait <id>').description('Wait for Session idle, input required, or timeout (not prompt completion)')
  .option('--timeout-ms <n>', 'Host wait bound in milliseconds', integer(0))
  .option('--after-seq <n>', 'Output after this sequence', integer(-1))
  .option('--max-messages <n>', 'Output message bound', integer(1))
  .action(async (id: string, opts: { timeoutMs?: number; afterSeq?: number; maxMessages?: number }) => {
    nonempty(id, 'Session id')
    await runCommand(async client => {
      requireMethod(client, 'waitSession')
      return client.waitSession(id, readOptions(opts))
    })
  })
session.command('resolve <id> <request-id>').description('Reconcile the original request acceptance without resending')
  .option('--max-messages <n>', 'Messages per history page', integer(1))
  .option('--page-limit <n>', 'Maximum history pages', integer(1))
  .action(async (id: string, requestId: string, opts: { maxMessages?: number; pageLimit?: number }) => {
    nonempty(id, 'Session id')
    nonempty(requestId, 'request id')
    await runCommand(async client => {
      requireMethod(client, 'resolvePrompt')
      return client.resolvePrompt(id, requestId, readOptions(opts))
    })
  })
session.command('send <id> [text]').description('Submit one text prompt; report admission, never completion')
  .addOption(new Option('--queue', 'Queue for the next turn (default)').conflicts('steer'))
  .addOption(new Option('--steer', 'Steer the active turn').conflicts('queue'))
  .option('--stdin', 'Read UTF-8 prompt text from stdin')
  .action(async (id: string, argument: string | undefined, opts: { steer?: boolean; stdin?: boolean }) => {
    nonempty(id, 'Session id')
    if (Boolean(opts.stdin) === (argument !== undefined)) throw inputError('Supply exactly one text argument or --stdin')
    const text = nonempty(opts.stdin ? await streamText(addAbortSignal(signal, process.stdin)) : argument!, 'prompt')
    await runCommand(async client => owned(client, id, async handle => {
      requireMethod(handle, 'prompt')
      let requestId: string | undefined
      try {
        return await handle.prompt({
          content: [{ type: 'text', text }],
          mode: opts.steer ? 'steer' : 'queue',
          signal,
          onRequestId: value => {
            requestId = value
            process.stderr.write(`requestId: ${value} (minted, not an acceptance ACK)\n`)
          },
        })
      } catch (error) {
        // A thrown failure after mint cannot prove the dispatch outcome.
        if (requestId !== undefined) return { kind: 'unknown', code: codeOf(error) ?? 'CTL_PROMPT_OUTCOME_UNKNOWN', message: messageOf(error), requestId }
        throw error
      }
    }))
  })
session.command('follow <id>').description('Observe live Session changes as NDJSON until interrupted or terminal failure')
  .action(async (id: string) => {
    streaming = true
    nonempty(id, 'Session id')
    await runCommand(async client => owned(client, id, handle => followSession(handle, signal, frame => {
      if (!outputFailure) process.stdout.write(JSON.stringify(frame) + '\n')
    })))
  })

process.on('SIGINT', onInterrupt)
process.on('SIGTERM', onTerminate)
process.stdout.on('error', onOutputError)
try {
  await program.parseAsync(process.argv)
} catch (error) {
  if (error instanceof CommanderError) {
    resultExit = error.exitCode === 0 ? 0 : 2
    if (resultExit !== 0 && program.opts<GlobalOptions>().json) {
      output(errorResult(error))
      resultExit = 2
    }
  } else {
    const result = errorResult(error)
    output(result)
    resultExit = errorExit(error)
  }
} finally {
  if (!outputFailure) await new Promise<void>(resolve => process.stdout.write('', () => resolve()))
  process.off('SIGINT', onInterrupt)
  process.off('SIGTERM', onTerminate)
  process.stdout.off('error', onOutputError)
}
if (outputFailure) {
  process.stderr.write('Output failed: ' + outputFailure.message + '\n')
  // A failed local output channel cannot revoke an authoritative receipt.
  if (finalResult?.kind === 'accepted' || finalResult?.kind === 'unknown') {
    process.stderr.write(JSON.stringify(finalResult) + '\n')
  } else if (resultExit === 0) {
    resultExit = 4
  }
}
process.exitCode = resultExit === 3 ? 3 : interrupted ?? (cleanupFailed && resultExit === 0 ? 4 : resultExit)
