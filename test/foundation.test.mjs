import { afterEach, beforeEach, expect, test } from 'vitest'
import { mkdirSync, writeFileSync, renameSync, symlinkSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { consumer } from './support/consumer.mjs'

let scene
beforeEach(() => { scene = consumer() })
afterEach(() => scene.close())

test('help and version do not load a missing configuration or runtime', () => {
  for (const option of ['--help', '--version']) {
    const result = scene.run(['--config', join(scene.root, 'missing.toml'), option], { PATH: '/nonexistent' })
    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout).not.toBe('')
  }
  expect(scene.calls()).toEqual([])
})

test('the selected TOML profile owns the SDK and doctor closes the authenticated client', () => {
  const result = scene.run(['--config', scene.config, 'doctor', '--json'])
  expect(result.status, result.stderr + result.stdout).toBe(0)
  const output = JSON.parse(result.stdout)
  expect(output).toMatchObject({ kind: 'ok', value: { profile: scene.profile, dshHome: scene.dshHome, dshAnchor: scene.anchor, host: { identity: { hostPid: 123 } } } })
  expect(scene.calls()).toEqual([{ method: 'attach', args: [scene.profile, scene.anchor, scene.dshHome] }, { method: 'close', args: [] }])
})

test('explicit CLI profile and home win over environment and config; environment wins over config', () => {
  const cli = scene.run(['host', 'status', '--json', '--config', scene.config, '--profile', scene.profile, '--dsh-home', scene.dshHome],
    { DSH_HOME: '/wrong', DSH_PI_CTL_PROFILE: 'wrong' })
  expect(cli.status, cli.stdout + cli.stderr).toBe(0)
  const config = join(scene.root, 'wrong.toml')
  writeFileSync(config, `profile="wrong"\ndsh_home="/wrong"\ndsh_anchor="${scene.anchor}"\n`)
  const env = scene.run(['--config', config, '--json', 'host', 'status'], { DSH_HOME: scene.dshHome, DSH_PI_CTL_PROFILE: scene.profile })
  expect(env.status, env.stdout + env.stderr).toBe(0)
  expect(scene.calls().filter(row => row.method === 'attach').map(row => row.args)).toEqual([[scene.profile, scene.anchor, scene.dshHome], [scene.profile, scene.anchor, scene.dshHome]])
})

test('default XDG config is read without searching the working directory', () => {
  const path = join(scene.env.XDG_CONFIG_HOME, 'dsh-pi-ctl', 'config.toml')
  mkdirSync(dirname(path), { recursive: true })
  renameSync(scene.config, path)
  const result = scene.run(['host', 'status', '--json'])
  expect(result.status, result.stdout + result.stderr).toBe(0)
})

test('missing or malformed explicit config and unsafe profile fail before any attach', () => {
  const missing = scene.run(['--config', join(scene.root, 'missing'), '--json', 'doctor'])
  expect(missing.status).toBe(2)
  const traversal = scene.run(['--config', scene.config, '--profile', '../other', '--json', 'doctor'])
  expect(traversal.status).toBe(2)
  writeFileSync(scene.config, 'profile = [')
  const malformed = scene.run(['--config', scene.config, '--json', 'doctor'])
  expect(malformed.status).toBe(2)
  expect(scene.calls()).toEqual([])
})

test('a resolved ancestor SDK cannot substitute for the selected profile installation', () => {
  const ancestor = join(scene.dshHome, 'node_modules', '@xmoon76', 'dsh-pi-tui')
  mkdirSync(dirname(ancestor), { recursive: true })
  renameSync(scene.sdkDir, ancestor)
  const result = scene.run(['--config', scene.config, '--json', 'doctor'])
  expect(result.status).toBe(4)
  expect(JSON.parse(result.stdout)).toMatchObject({ kind: 'error', code: 'CTL_DISCOVERY_FAILED' })
  expect(scene.calls()).toEqual([])
})

test('a real package-bin symlink is accepted but a nearby unrelated executable is not', () => {
  const bin = join(scene.root, 'bin')
  mkdirSync(bin)
  symlinkSync(join(dirname(scene.anchor), 'bin.js'), join(bin, 'dsh'))
  writeFileSync(scene.config, `profile="${scene.profile}"\ndsh_home="${scene.dshHome}"\n`)
  const result = scene.run(['--config', scene.config, '--json', 'host', 'status'], { PATH: bin })
  expect(result.status, result.stdout + result.stderr).toBe(0)
  const unrelated = join(scene.root, 'runtime', 'node_modules', '.bin')
  mkdirSync(unrelated)
  writeFileSync(join(unrelated, 'dsh'), '#!/bin/sh\nexit 0\n', { mode: 0o755 })
  const rejected = scene.run(['--config', scene.config, '--json', 'doctor'], { PATH: unrelated })
  expect(rejected.status).toBe(4)
  expect(scene.calls().filter(row => row.method === 'attach')).toHaveLength(1)
})

test('recognized package-manager shim targets must match the resolved DSH package bin', () => {
  const bin = join(scene.root, 'runtime', 'node_modules', '.bin')
  mkdirSync(bin)
  writeFileSync(scene.config, `profile="${scene.profile}"\ndsh_home="${scene.dshHome}"\n`)
  for (const marker of ['# aube-bin-shim v2 target=', '# cmd-shim-target=']) {
    writeFileSync(join(bin, 'dsh'), '#!/bin/sh\n' + marker + '../@deepseek-ai/dsh/bin.js\n', { mode: 0o755 })
    const result = scene.run(['--config', scene.config, '--json', 'host', 'status'], { PATH: bin })
    expect(result.status, result.stdout + result.stderr).toBe(0)
  }
  writeFileSync(join(bin, 'other'), '#!/bin/sh\n', { mode: 0o755 })
  writeFileSync(join(bin, 'dsh'), '#!/bin/sh\n# cmd-shim-target=other\n', { mode: 0o755 })
  const rejected = scene.run(['--config', scene.config, '--json', 'doctor'], { PATH: bin })
  expect(rejected.status).toBe(4)
  expect(scene.calls().filter(row => row.method === 'attach')).toHaveLength(2)
})

test('missing host is a failure and old wire compatibility is not silently accepted', () => {
  const absent = scene.run(['--config', scene.config, '--json', 'doctor'], { FIXTURE_HOST: 'absent' })
  expect(absent.status).toBe(4)
  expect(JSON.parse(absent.stdout)).toMatchObject({ code: 'NATIVE_CLIENT_HOST_UNAVAILABLE' })
  const old = scene.run(['--config', scene.config, '--json', 'host', 'status'], { FIXTURE_PROTOCOL: 'dsh-pi-tui/local/2' })
  expect(old.status).toBe(4)
  expect(JSON.parse(old.stdout)).toMatchObject({ code: 'CTL_SDK_PROTOCOL' })
  expect(scene.calls().map(row => row.method)).toEqual(['attach', 'attach', 'close'])
})

test('status and doctor preserve a disconnected carrier identity instead of claiming readiness', () => {
  const status = scene.run(['--config', scene.config, '--json', 'host', 'status'], { FIXTURE_TRANSPORT: 'reconnecting' })
  expect(status.status).toBe(4)
  expect(JSON.parse(status.stdout)).toMatchObject({ kind: 'ok', value: { transport: 'reconnecting', identity: { hostPid: 123 } } })
  const doctor = scene.run(['--config', scene.config, '--json', 'doctor'], { FIXTURE_TRANSPORT: 'reconnecting' })
  expect(doctor.status).toBe(4)
  expect(JSON.parse(doctor.stdout)).toMatchObject({ kind: 'ok', value: { host: { transport: 'reconnecting', identity: { hostPid: 123 } } } })
})
