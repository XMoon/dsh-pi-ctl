import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { parse, stringify } from 'smol-toml'
import { CliError, codeOf, messageOf } from './errors.js'

export interface GlobalOptions {
  profile?: string
  dshHome?: string
  config?: string
  json?: boolean
}

export interface Config {
  profile?: string
  dshHome?: string
  dshAnchor?: string
  configPath: string
  stored: Partial<Record<ConfigKey, string>>
  sources: Record<ConfigKey, 'cli' | 'environment' | 'file' | 'default'>
}
export type SelectedConfig = Config & { profile: string }
const keys = ['profile', 'dsh_home', 'dsh_anchor'] as const
export type ConfigKey = typeof keys[number]
export function configKey(key: string): ConfigKey {
  if (!keys.includes(key as ConfigKey)) throw new CliError('CTL_CONFIG_FIELD', 'Expected profile, dsh_home or dsh_anchor.', 2)
  return key as ConfigKey
}
export function validProfile(value: string): string {
  if (!value.trim() || /[\\/\0]/.test(value) || ['.', '..', 'node_modules'].includes(value)) {
    throw new CliError('CTL_PROFILE_REQUIRED', 'Specify a valid Profile with --profile, DSH_PI_CTL_PROFILE, or config.toml.', 2)
  }
  return value
}

export function absolutePath(value: string): string {
  if (value === '~') return homedir()
  if (value.startsWith('~/')) return join(homedir(), value.slice(2))
  return resolve(value)
}

function readConfig(path: string, explicit: boolean): Config['stored'] {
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
  const result: Config['stored'] = {}
  for (const [key, value] of Object.entries(parsed)) {
    if (!['profile', 'dsh_home', 'dsh_anchor'].includes(key) || typeof value !== 'string' || value.trim() === '') {
      throw new CliError('CTL_CONFIG_FIELD', `${path}: invalid or unknown field ${key}`, 2)
    }
    result[configKey(key)] = key === 'profile' ? validProfile(value) : value
  }
  return result
}

export function configPath(options: GlobalOptions, env: NodeJS.ProcessEnv = process.env): string {
  const configHome = env.XDG_CONFIG_HOME && isAbsolute(env.XDG_CONFIG_HOME)
    ? env.XDG_CONFIG_HOME
    : join(homedir(), '.config')
  return options.config === undefined
    ? join(configHome, 'dsh-pi-ctl', 'config.toml')
    : absolutePath(options.config)
}
export function loadConfig(options: GlobalOptions, env: NodeJS.ProcessEnv = process.env, allowCreate = false): Config {
  const path = configPath(options, env)
  const file = readConfig(path, options.config !== undefined && !allowCreate)
  const profile = options.profile ?? env.DSH_PI_CTL_PROFILE ?? file.profile
  return {
    profile: profile === undefined ? undefined : validProfile(profile),
    configPath: path,
    dshHome: options.dshHome ?? env.DSH_HOME ?? file.dsh_home,
    dshAnchor: file.dsh_anchor === undefined ? undefined : absolutePath(file.dsh_anchor),
    stored: file,
    sources: {
      profile: options.profile !== undefined ? 'cli' : env.DSH_PI_CTL_PROFILE !== undefined ? 'environment' : file.profile !== undefined ? 'file' : 'default',
      dsh_home: options.dshHome !== undefined ? 'cli' : env.DSH_HOME !== undefined ? 'environment' : file.dsh_home !== undefined ? 'file' : 'default',
      dsh_anchor: file.dsh_anchor !== undefined ? 'file' : 'default',
    },
  }
}

export function configView(config: Config) {
  return {
    profile: { value: config.profile ?? null, source: config.sources.profile },
    dsh_home: { value: config.dshHome ?? null, source: config.sources.dsh_home },
    dsh_anchor: { value: config.dshAnchor ?? null, source: config.sources.dsh_anchor },
  }
}

export function storedValue(key: ConfigKey, value: string): string {
  if (!value.trim() || value.includes('\0')) throw new CliError('CTL_CONFIG_FIELD', 'Config values must not be empty.', 2)
  return key === 'profile' ? validProfile(value) : absolutePath(value)
}

export function saveConfig(config: Config, stored: Config['stored']): void {
  let temp: string | undefined
  try {
    mkdirSync(dirname(config.configPath), { recursive: true, mode: 0o700 })
    temp = mkdtempSync(join(dirname(config.configPath), '.config-'))
    const path = join(temp, 'config.toml')
    writeFileSync(path, stringify(stored), { mode: 0o600 })
    renameSync(path, config.configPath)
  } catch (error) {
    throw new CliError('CTL_CONFIG_WRITE', `${config.configPath}: ${messageOf(error)}`, 2)
  } finally {
    if (temp !== undefined) rmSync(temp, { recursive: true, force: true })
  }
}
