#!/usr/bin/env node
import { Command, CommanderError } from 'commander'
import { readFileSync } from 'node:fs'
import type { NativeClient, NativeClientStatus } from '@xmoon76/dsh-pi-tui/native-client'
import { loadConfig, type GlobalOptions } from './config.js'
import { discover, type Discovery } from './discovery.js'
import { withClient, requireMethod } from './client.js'
import { errorExit, errorResult, exitFor, formatResult, type Result } from './output.js'

const version = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version as string
const program = new Command()
const controller = new AbortController()
let interrupted: number | undefined
let outputFailure: Error | undefined
let cleanupFailed = false
let streaming = false
let resultExit = 0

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
  if (!outputFailure) process.stdout.write(formatResult(result, Boolean(program.opts<GlobalOptions>().json)))
  resultExit = exitFor(result)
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
    if (streaming) process.stdout.write(JSON.stringify({ type: 'error', result }) + '\n')
    else output(result)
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
  if (resultExit !== 3) resultExit = 1
}
process.exitCode = resultExit === 3 ? 3 : interrupted ?? (cleanupFailed && resultExit === 0 ? 4 : resultExit)
