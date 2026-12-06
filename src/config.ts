import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import { parse } from 'smol-toml'
import { CliError, codeOf, messageOf } from './errors.js'

export interface GlobalOptions {
  profile?: string
  dshHome?: string
  config?: string
  json?: boolean
}

export interface Config {
  profile: string
  dshHome?: string
  dshAnchor?: string
  configPath: string
}

export function absolutePath(value: string): string {
  if (value === '~') return homedir()
  if (value.startsWith('~/')) return join(homedir(), value.slice(2))
  return resolve(value)
}

function readConfig(path: string, explicit: boolean): Record<string, string> {
  let source: string
  try {
    source = readFileSync(path, 'utf8')
  } catch (error) {
    if (!explicit && codeOf(error) === 'ENOENT') return {}
    throw new CliError('CTL_CONFIG_READ', `${path}: ${messageOf(error)}`, 2)
  }
  let parsed: Record<string, unknown>
  try {
    parsed = parse(source)
  } catch (error) {
    throw new CliError('CTL_CONFIG_PARSE', `${path}: ${messageOf(error)}`, 2)
  }
  const result: Record<string, string> = {}
  for (const [key, value] of Object.entries(parsed)) {
    if (!['profile', 'dsh_home', 'dsh_anchor'].includes(key) || typeof value !== 'string' || value.trim() === '') {
      throw new CliError('CTL_CONFIG_FIELD', `${path}: invalid or unknown field ${key}`, 2)
    }
    result[key] = value
  }
  return result
}

export function loadConfig(options: GlobalOptions, env: NodeJS.ProcessEnv = process.env): Config {
  const configHome = env.XDG_CONFIG_HOME && isAbsolute(env.XDG_CONFIG_HOME)
    ? env.XDG_CONFIG_HOME
    : join(homedir(), '.config')
  const configPath = options.config === undefined
    ? join(configHome, 'dsh-pi-ctl', 'config.toml')
    : absolutePath(options.config)
  const file = readConfig(configPath, options.config !== undefined)
  const profile = options.profile ?? env.DSH_PI_CTL_PROFILE ?? file.profile
  if (!profile || profile.trim() === '' || /[\\/]/.test(profile) || ['.', '..', 'node_modules'].includes(profile)) {
    throw new CliError('CTL_PROFILE_REQUIRED', 'Specify a valid Profile with --profile, DSH_PI_CTL_PROFILE, or config.toml.', 2)
  }
  return {
    profile,
    configPath,
    dshHome: options.dshHome ?? env.DSH_HOME ?? file.dsh_home,
    dshAnchor: file.dsh_anchor === undefined ? undefined : absolutePath(file.dsh_anchor),
  }
}
