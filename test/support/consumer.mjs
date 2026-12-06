import { mkdirSync, writeFileSync, mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'

const parent = resolve('.ctl-test')
mkdirSync(parent, { recursive: true, mode: 0o700 })

// This is a CLI-composition test double for the external installed SDK and
// path helpers. It makes no claim about real DSH, wire or process identity.
export function consumer() {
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
  const dshDir = pkg(runtime, '@deepseek-ai/dsh', { version: '0.2.2-rc.5', bin: { dsh: 'bin.js' } })
  const anchor = join(dshDir, 'package.json')
  writeFileSync(join(dshDir, 'bin.js'), '#!/usr/bin/env node\n', { mode: 0o755 })
  pkg(runtime, '@deepseek-ai/dsh-home-paths', { exports: './index.mjs' }, `
    import { resolve } from 'node:path'
    export const resolveDshHome = configured => resolve(configured ?? process.env.DSH_HOME)
  `)
  pkg(runtime, '@deepseek-ai/dsh-app-boot', { exports: './index.mjs' }, `
    import { join } from 'node:path'
    import { readFileSync } from 'node:fs'
    export const resolveProfileDir = (name, home) => join(home, 'profiles', name)
    export const readProfileManifest = (_, dir) => JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
  `)
  mkdirSync(profileDir, { recursive: true })
  writeFileSync(join(profileDir, 'package.json'), JSON.stringify({ dependencies: { '@xmoon76/dsh-pi-tui': '1.0.0' } }))
  const sdkDir = pkg(join(profileDir, 'node_modules'), '@xmoon76/dsh-pi-tui', { exports: { './package.json': './package.json', './native-client': './index.mjs' } }, `
    import { appendFileSync } from 'node:fs'
    const record = (method, args = []) => appendFileSync(${JSON.stringify(trace)}, JSON.stringify({ method, args }) + '\\n')
    export const NATIVE_CLIENT_API_VERSION = 1
    export async function attachNativeClient(opts) {
      record('attach', [opts.profile, opts.dshAnchor, process.env.DSH_HOME])
      if (process.env.FIXTURE_HOST === 'absent') throw Object.assign(new Error('Host unavailable'), { code: 'NATIVE_CLIENT_HOST_UNAVAILABLE' })
      return {
        status() { return { kind: 'ok', value: { transport: 'connected', identity: { protocol: process.env.FIXTURE_PROTOCOL ?? 'dsh-pi-tui/local/3', hostPid: 123, scopeId: 'scope', instanceId: 'instance' } } } },
        async close() { record('close') },
      }
    }
  `)
  const config = join(root, 'config.toml')
  writeFileSync(config, `profile = "${profile}"\ndsh_home = "${dshHome}"\ndsh_anchor = "${anchor}"\n`)
  const env = { ...process.env, XDG_CONFIG_HOME: join(root, 'xdg'), DSH_HOME: undefined, DSH_PI_CTL_PROFILE: undefined }
  function run(args, extra = {}, input) {
    const merged = { ...env, ...extra }
    for (const key of Object.keys(merged)) if (merged[key] === undefined) delete merged[key]
    const result = spawnSync(process.execPath, [resolve('dist/cli.js'), ...args], { env: merged, encoding: 'utf8', timeout: 15_000, input })
    if (result.error) throw result.error
    return result
  }
  function calls() {
    try { return readFileSync(trace, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse) }
    catch (error) { if (error.code === 'ENOENT') return []; throw error }
  }
  return { root, profile, profileDir, sdkDir, dshHome, anchor, config, env, trace, run, calls, close: () => rmSync(root, { recursive: true, force: true }) }
}
