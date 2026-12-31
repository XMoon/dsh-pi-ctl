import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { parse, stringify } from 'smol-toml'
import { CliError, codeOf, inputError, messageOf } from './errors.js'

export interface GlobalOptions {
  profile?: string
  dshHome?: string
  config?: string
  json?: boolean
  host?: string
  fast?: boolean
}

export interface StoredRemoteHost {
  readonly url: string
}
export type StoredLocalHost = Record<string, never>
export type StoredHostEntry = StoredRemoteHost | StoredLocalHost
export interface StoredConfig {
  profile?: string
  dsh_home?: string
  dsh_anchor?: string
  default_host?: string
  hosts?: Record<string, StoredHostEntry>
}
export type ConfigSource = 'cli' | 'environment' | 'file' | 'default'
export interface Config {
  profile?: string
  dshHome?: string
  dshAnchor?: string
  host?: string
  configPath: string
  stored: StoredConfig
  sources: Record<ConfigKey | 'default_host' | 'hosts', ConfigSource>
}
export type SelectedConfig = Config & { profile: string }
const keys = ['profile', 'dsh_home', 'dsh_anchor'] as const
export type ConfigKey = typeof keys[number]
export type ConfigPath =
  | { readonly kind: 'scalar'; readonly key: ConfigKey }
  | { readonly kind: 'default_host' }
  | { readonly kind: 'hosts' }
  | { readonly kind: 'host'; readonly key: string }
  | { readonly kind: 'host_url'; readonly key: string }
export type HostTarget = { readonly kind: 'local' } | { readonly kind: 'remote'; readonly baseUrl: string }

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

function configFieldError(message: string): CliError {
  return new CliError('CTL_CONFIG_FIELD', message, 2)
}

export function validHostKey(value: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9_-]*$/u.test(value)
}

function parseRemoteBaseUrl(value: string): string | undefined {
  if (value === '' || /[\u0000-\u0020\u007f?#]/u.test(value)) return undefined
  let url: URL
  try { url = new URL(value) } catch { return undefined }
  if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.hostname === ''
    || url.username !== '' || url.password !== '') return undefined
  if (!url.pathname.endsWith('/')) url.pathname += '/'
  return url.href
}

export function canonicalRemoteBaseUrl(value: string): string {
  const canonical = parseRemoteBaseUrl(value)
  if (canonical === undefined) {
    throw configFieldError('Invalid Remote Host URL; expected an absolute HTTP(S) URL without credentials, query, fragment or whitespace.')
  }
  return canonical
}

function parseHostsTable(value: unknown): Record<string, StoredHostEntry> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw configFieldError('Invalid hosts configuration table.')
  const entries: [string, StoredHostEntry][] = []
  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
    if (!validHostKey(key)) throw configFieldError('Invalid Host key in hosts configuration.')
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw configFieldError('Invalid Host entry in hosts configuration.')
    const fields = Object.keys(raw as Record<string, unknown>)
    if (key === 'local') {
      if (fields.length !== 0) throw configFieldError('The local Host entry must be empty.')
      entries.push(['local', {}])
    } else {
      if (fields.length !== 1 || fields[0] !== 'url') throw configFieldError('A remote Host entry must contain only url.')
      const url = (raw as Record<string, unknown>).url
      if (typeof url !== 'string') throw configFieldError('Invalid Remote Host URL.')
      entries.push([key, { url: canonicalRemoteBaseUrl(url) }])
    }
  }
  return Object.fromEntries(entries)
}

function readConfig(path: string, explicit: boolean): StoredConfig {
  let source: string
  try {
    source = readFileSync(path, 'utf8')
  } catch (error) {
    if (!explicit && codeOf(error) === 'ENOENT') return {}
    throw new CliError('CTL_CONFIG_READ', `${path}: ${messageOf(error)}`, 2)
  }
  let parsed: unknown
  try {
    parsed = parse(source)
  } catch (error) {
    const line = typeof error === 'object' && error !== null && 'line' in error && typeof error.line === 'number' ? error.line : undefined
    const column = typeof error === 'object' && error !== null && 'column' in error && typeof error.column === 'number' ? error.column : undefined
    const rawReason = messageOf(error).split('\n', 1)[0]!.replace(/^Invalid TOML document:\s*/i, '').trim()
    const reason = rawReason.replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, 160)
    const location = line === undefined ? '' : column === undefined ? ` at line ${line}` : ` at line ${line}, column ${column}`
    throw new CliError('CTL_CONFIG_PARSE', `${path}: invalid TOML configuration${location}${reason === '' ? '' : `: ${reason}`}`, 2)
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw configFieldError(`${path}: invalid configuration`)
  const result: StoredConfig = {}
  for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
    if (key === 'profile' || key === 'dsh_home' || key === 'dsh_anchor') {
      if (typeof value !== 'string' || value.trim() === '') throw configFieldError(`${path}: invalid configuration field`)
      result[key] = key === 'profile' ? validProfile(value) : value
    } else if (key === 'default_host') {
      if (typeof value !== 'string' || !validHostKey(value)) throw configFieldError(`${path}: invalid configuration field`)
      result.default_host = value
    } else if (key === 'hosts') {
      result.hosts = parseHostsTable(value)
    } else {
      throw configFieldError(`${path}: invalid or unknown field`)
    }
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
  const profile = options.profile !== undefined
    ? validProfile(options.profile)
    : env.DSH_PI_CTL_PROFILE !== undefined
      ? validProfile(env.DSH_PI_CTL_PROFILE)
      : file.profile
  return {
    profile,
    host: options.host,
    configPath: path,
    dshHome: options.dshHome ?? env.DSH_HOME ?? file.dsh_home,
    dshAnchor: file.dsh_anchor === undefined ? undefined : absolutePath(file.dsh_anchor),
    stored: file,
    sources: {
      profile: options.profile !== undefined ? 'cli' : env.DSH_PI_CTL_PROFILE !== undefined ? 'environment' : file.profile !== undefined ? 'file' : 'default',
      dsh_home: options.dshHome !== undefined ? 'cli' : env.DSH_HOME !== undefined ? 'environment' : file.dsh_home !== undefined ? 'file' : 'default',
      dsh_anchor: file.dsh_anchor !== undefined ? 'file' : 'default',
      default_host: file.default_host !== undefined ? 'file' : 'default',
      hosts: file.hosts !== undefined ? 'file' : 'default',
    },
  }
}

export function effectiveHosts(stored: StoredConfig): Record<string, StoredHostEntry> {
  return Object.fromEntries([
    ['local', {}],
    ...(stored.hosts === undefined ? [] : Object.entries(stored.hosts).filter(([key]) => key !== 'local')),
  ])
}

export function configView(config: Config) {
  const configuredHosts = config.stored.hosts !== undefined
  const storedDefault = config.stored.default_host
  return {
    profile: { value: config.profile ?? null, source: config.sources.profile },
    dsh_home: { value: config.dshHome ?? null, source: config.sources.dsh_home },
    dsh_anchor: { value: config.dshAnchor ?? null, source: config.sources.dsh_anchor },
    hosts: { value: effectiveHosts(config.stored), source: configuredHosts ? 'file' as const : 'default' as const },
    default_host: { value: storedDefault ?? 'local', source: storedDefault !== undefined ? 'file' as const : 'default' as const },
  }
}

export function parseConfigPath(key: string): ConfigPath {
  if ((keys as readonly string[]).includes(key)) return { kind: 'scalar', key: key as ConfigKey }
  if (key === 'default_host') return { kind: 'default_host' }
  if (key === 'hosts') return { kind: 'hosts' }
  if (key.startsWith('hosts.')) {
    const parts = key.split('.')
    if (parts.length === 2 && validHostKey(parts[1]!)) return { kind: 'host', key: parts[1]! }
    if (parts.length === 3 && validHostKey(parts[1]!) && parts[2] === 'url') return { kind: 'host_url', key: parts[1]! }
  }
  throw configFieldError('Expected profile, dsh_home, dsh_anchor, default_host, hosts, hosts.<key> or hosts.<key>.url.')
}

function configPathKey(path: ConfigPath): string {
  switch (path.kind) {
    case 'scalar': return path.key
    case 'default_host': return 'default_host'
    case 'hosts': return 'hosts'
    case 'host': return `hosts.${path.key}`
    case 'host_url': return `hosts.${path.key}.url`
  }
}

export function configValue(config: Config, key: string) {
  const path = parseConfigPath(key)
  if (path.kind === 'scalar') return configView(config)[path.key]
  if (path.kind === 'default_host') return configView(config).default_host
  if (path.kind === 'hosts') return configView(config).hosts
  const explicit = config.stored.hosts !== undefined && Object.hasOwn(config.stored.hosts, path.key)
  const entry = explicit ? config.stored.hosts![path.key] : path.key === 'local' ? {} : undefined
  if (path.kind === 'host') {
    return entry === undefined
      ? { value: null, source: 'default' as const }
      : { value: entry, source: explicit ? 'file' as const : 'default' as const }
  }
  if (entry === undefined) return { value: null, source: 'default' as const }
  if (path.key === 'local' || !('url' in entry)) return { value: null, source: explicit ? 'file' as const : 'default' as const }
  return { value: entry.url, source: 'file' as const }
}

function storedRemoteUrl(stored: StoredConfig, key: string): string | undefined {
  if (stored.hosts === undefined || !Object.hasOwn(stored.hosts, key)) return undefined
  const entry = stored.hosts[key]
  return entry !== undefined && 'url' in entry ? entry.url : undefined
}

export function resolveHostTarget(config: Config): HostTarget {
  if (config.host !== undefined) {
    if (config.host === 'local') return { kind: 'local' }
    if (validHostKey(config.host)) {
      const url = storedRemoteUrl(config.stored, config.host)
      if (url === undefined) throw inputError('Unknown Host key; register it with config set hosts.<key>.url or pass an absolute HTTP(S) URL.')
      return { kind: 'remote', baseUrl: url }
    }
    const canonical = parseRemoteBaseUrl(config.host)
    if (canonical === undefined) {
      throw inputError('Invalid --host selector; expected local, a registered Host key, or an absolute HTTP(S) URL without credentials, query, fragment or whitespace.')
    }
    return { kind: 'remote', baseUrl: canonical }
  }
  const storedDefault = config.stored.default_host
  if (storedDefault === undefined || storedDefault === 'local') return { kind: 'local' }
  const url = storedRemoteUrl(config.stored, storedDefault)
  if (url === undefined) throw configFieldError('The configured default Host is not registered; reset default_host or restore its hosts entry.')
  return { kind: 'remote', baseUrl: url }
}

export function resolveCredentialTarget(config: Config, selector: string): Extract<HostTarget, { kind: 'remote' }> {
  if (selector === 'local') throw inputError('Remote credential commands require a Remote Host key or URL; local is not supported.')
  if (validHostKey(selector)) {
    const url = storedRemoteUrl(config.stored, selector)
    if (url === undefined) throw inputError('Unknown Host key; register it before using remote credentials.')
    return { kind: 'remote', baseUrl: url }
  }
  const canonical = parseRemoteBaseUrl(selector)
  if (canonical === undefined) {
    throw inputError('Invalid Remote Host selector; expected a registered Host key or an absolute HTTP(S) URL without credentials, query, fragment or whitespace.')
  }
  return { kind: 'remote', baseUrl: canonical }
}

export function storedValue(key: ConfigKey, value: string): string {
  if (!value.trim() || value.includes('\0')) throw new CliError('CTL_CONFIG_FIELD', 'Config values must not be empty.', 2)
  return key === 'profile' ? validProfile(value) : absolutePath(value)
}

export function applyConfigSet(config: Config, key: string, value: string): { stored: StoredConfig; key: string; storedValue: string } {
  const path = parseConfigPath(key)
  if (path.kind === 'scalar') {
    const stored = storedValue(path.key, value)
    return { stored: { ...config.stored, [path.key]: stored }, key: path.key, storedValue: stored }
  }
  if (path.kind === 'default_host') {
    if (!validHostKey(value) || (value !== 'local' && storedRemoteUrl(config.stored, value) === undefined)) {
      throw configFieldError('default_host must name an existing registered Host key or local.')
    }
    return { stored: { ...config.stored, default_host: value }, key: 'default_host', storedValue: value }
  }
  if (path.kind === 'host_url') {
    if (path.key === 'local') throw configFieldError('The built-in local Host cannot have a URL.')
    const canonical = canonicalRemoteBaseUrl(value)
    const entries = new Map(Object.entries(config.stored.hosts ?? {}))
    entries.set(path.key, { url: canonical })
    return { stored: { ...config.stored, hosts: Object.fromEntries(entries) }, key: configPathKey(path), storedValue: canonical }
  }
  throw configFieldError('Only scalar keys, default_host and hosts.<key>.url can be set.')
}

export function applyConfigUnset(config: Config, key: string): { stored: StoredConfig; key: string; changed: boolean } {
  const path = parseConfigPath(key)
  if (path.kind === 'scalar') {
    if (!Object.hasOwn(config.stored, path.key)) return { stored: config.stored, key: path.key, changed: false }
    const stored = { ...config.stored }
    delete stored[path.key]
    return { stored, key: path.key, changed: true }
  }
  if (path.kind === 'default_host') {
    if (!Object.hasOwn(config.stored, 'default_host')) return { stored: config.stored, key: 'default_host', changed: false }
    const stored = { ...config.stored }
    delete stored.default_host
    return { stored, key: 'default_host', changed: true }
  }
  if (path.kind === 'host') {
    if (path.key === 'local') throw configFieldError('The built-in local Host cannot be removed.')
    if (config.stored.hosts === undefined || !Object.hasOwn(config.stored.hosts, path.key)) {
      return { stored: config.stored, key: configPathKey(path), changed: false }
    }
    if (config.stored.default_host === path.key) throw configFieldError('Reset default_host before removing the current default Host.')
    const entries = new Map(Object.entries(config.stored.hosts))
    entries.delete(path.key)
    const stored: StoredConfig = { ...config.stored }
    if (entries.size === 0) delete stored.hosts
    else stored.hosts = Object.fromEntries(entries)
    return { stored, key: configPathKey(path), changed: true }
  }
  if (path.kind === 'host_url') throw configFieldError('A Host url is required; remove the Host mapping with config unset hosts.<key>.')
  throw configFieldError('Only scalar keys, default_host and hosts.<key> can be unset.')
}

export function latestStoredConfig(config: Config): StoredConfig {
  return readConfig(config.configPath, false)
}

export function saveConfig(config: Config, stored: StoredConfig): void {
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
