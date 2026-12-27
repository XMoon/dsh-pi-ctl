import { beforeEach, afterEach, expect, test } from 'vitest'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { consumer } from './support/consumer.mjs'

let scene
beforeEach(() => { scene = consumer() })
afterEach(() => scene.close())
const run = (args, env) => scene.run(['--config', scene.config, '--json', ...args], env)
const body = result => JSON.parse(result.stdout)
const operations = () => scene.calls().filter(row => !['attach', 'close'].includes(row.method))

test('Host command and skill catalogs are distinct owned reads; command outcome retains actual execution identity', () => {
  const commands = run(['command', 'list', 'one'])
  expect(commands.status, commands.stdout + commands.stderr).toBe(0)
  expect(body(commands)).toMatchObject({ kind: 'ok', value: [{ name: 'inspect', input: { attachments: true } }] })
  const skills = run(['skill', 'list', 'one'])
  expect(skills.status).toBe(0)
  expect(body(skills)).toMatchObject({ kind: 'ok', value: [{ name: 'helpful', modelInvocable: true }] })
  for (const [mode, exit, result] of [
    ['success', 0, { kind: 'completed', commandId: 'official-command', result: { kind: 'success' } }],
    ['error', 1, { kind: 'completed', commandId: 'official-command', result: { kind: 'error' } }],
    ['missing', 1, { kind: 'not-matched' }],
    ['unknown', 3, { kind: 'unknown' }],
  ]) {
    const execution = run(['command', 'run', 'one', '/inspect  literal  '], { FIXTURE_COMMAND: mode })
    expect(execution.status, execution.stdout + execution.stderr).toBe(exit)
    expect(body(execution)).toMatchObject(result)
    if (mode === 'missing' || mode === 'unknown') expect(body(execution)).not.toHaveProperty('commandId')
    expect(operations().slice(-4)).toEqual([{ method: 'listWorkspaces', args: [] }, { method: 'openSession', args: ['one'] }, { method: 'command', args: ['/inspect  literal  ', [], true] }, { method: 'session.close', args: [] }])
  }
  expect(operations().map(row => row.method).slice(0, 6)).toEqual(['openSession', 'commands', 'session.close', 'openSession', 'skills', 'session.close'])
  expect(operations().filter(row => row.method === 'command')).toHaveLength(4)
})

test('ordered local image/file bytes reach prompt and command without text rewriting, MIME inference or generic upload', () => {
  const file = join(scene.root, 'payload.bin')
  const image = join(scene.root, 'picture.png')
  writeFileSync(file, Buffer.from([0, 255, 10]))
  writeFileSync(image, Buffer.from([137, 80, 78, 71]))
  const attachments = ['--attachment', JSON.stringify({ type: 'image', path: image, mediaType: 'image/png', name: 'picture' }), '--attachment', JSON.stringify({ type: 'file', path: file })]
  const expected = [{ type: 'image', mediaType: 'image/png', name: 'picture', bytes: [137, 80, 78, 71] }, { type: 'file', name: 'payload.bin', bytes: [0, 255, 10] }]
  const prompt = run(['session', 'send', 'one', '  literal  ', ...attachments])
  expect(prompt.status, prompt.stdout + prompt.stderr).toBe(0)
  expect(operations().at(-2)).toEqual({ method: 'prompt', args: [[{ type: 'text', text: '  literal  ' }, ...expected], 'queue', true] })
  const only = run(['session', 'send', 'one', ...attachments])
  expect(only.status, only.stdout + only.stderr).toBe(0)
  expect(operations().at(-2)).toEqual({ method: 'prompt', args: [expected, 'queue', true] })
  const command = run(['command', 'run', 'one', '/inspect', ...attachments])
  expect(command.status, command.stdout + command.stderr).toBe(0)
  expect(operations().at(-2)).toEqual({ method: 'command', args: ['/inspect', expected, true] })
  expect(operations().map(row => row.method)).toEqual(['listWorkspaces', 'openSession', 'prompt', 'session.close', 'listWorkspaces', 'openSession', 'prompt', 'session.close', 'listWorkspaces', 'openSession', 'command', 'session.close'])
})

test('malformed or unreadable attachments fail before Host attach and command lines are not repaired', () => {
  for (const descriptor of ['{', JSON.stringify({ type: 'image', path: '/missing' }), JSON.stringify({ type: 'file', path: join(scene.root, 'absent') }), JSON.stringify({ type: 'file', path: scene.root })]) {
    const result = run(['session', 'send', 'one', '--attachment', descriptor])
    expect(result.status, result.stdout + result.stderr).toBe(2)
  }
  expect(run(['command', 'run', 'one', 'inspect']).status).toBe(2)
  expect(run(['attachment', 'read', 'one', 'null']).status).toBe(2)
  expect(scene.calls()).toEqual([])
})

test('image mediaType validation is delegated to the SDK and returns its input error', () => {
  const image = join(scene.root, 'picture.bmp')
  writeFileSync(image, Buffer.from([66, 77]))
  const descriptor = JSON.stringify({ type: 'image', path: image, mediaType: 'image/bmp' })
  for (const args of [
    ['session', 'send', 'one', '--attachment', descriptor],
    ['command', 'run', 'one', '/inspect', '--attachment', descriptor],
  ]) {
    const result = run(args)
    expect(result.status, result.stdout + result.stderr).toBe(2)
    expect(body(result)).toMatchObject({ kind: 'error', code: 'NATIVE_CLIENT_INVALID_INPUT' })
  }
  expect(scene.calls().map(row => row.method)).toEqual([
    'attach', 'listWorkspaces', 'openSession', 'session.close', 'close',
    'attach', 'listWorkspaces', 'openSession', 'command', 'session.close', 'close',
  ])
})

test('Host file range and full image reference remain passive; bytes are lossless base64 with actual metadata', () => {
  const file = run(['file', 'read', 'one', '../host-only.bin', '--base-file', '/host/path/base.md', '--offset', '6', '--length', '4'])
  expect(file.status, file.stdout + file.stderr).toBe(0)
  expect(body(file)).toEqual({ kind: 'ok', value: { absolutePath: '/host/data.bin', version: 'official-version', bytes: 10, offset: 6, eof: false, data: 'AP+ACg==', encoding: 'base64' } })
  const ref = { attachmentId: 'official-ref', mediaType: 'image/png', bytes: 4, width: 1, height: 1, originalDimensions: { width: 2, height: 2 } }
  const attachment = run(['attachment', 'read', 'one', JSON.stringify(ref)])
  expect(attachment.status, attachment.stdout + attachment.stderr).toBe(0)
  expect(body(attachment)).toEqual({ kind: 'ok', value: { attachment: ref, data: 'AP+ACg==', encoding: 'base64' } })
  expect(operations()).toEqual([{ method: 'readFile', args: ['one', { path: '../host-only.bin', baseFile: '/host/path/base.md', range: { offset: 6, length: 4 } }, true] }, { method: 'readAttachment', args: ['one', ref, true] }])
})

test('Host directory listing forwards the literal Host path with an AbortSignal and never opens the Session', () => {
  const entries = [{ name: 'src', type: 'directory' }, { name: 'README.md', type: 'file', size: 42 }, { name: 'link', type: 'other' }]
  const root = run(['file', 'list', 'one', '.'])
  expect(root.status, root.stdout + root.stderr).toBe(0)
  expect(body(root)).toEqual({ kind: 'ok', value: { path: '.', entries, truncated: false } })
  const sub = run(['file', 'list', 'one', 'src/sub'], { FIXTURE_FILE_LIST: 'truncated' })
  expect(sub.status, sub.stdout + sub.stderr).toBe(0)
  expect(body(sub)).toEqual({ kind: 'ok', value: { path: 'src/sub', entries, truncated: true } })
  expect(operations()).toEqual([
    { method: 'listFiles', args: ['one', { path: '.' }, true] },
    { method: 'listFiles', args: ['one', { path: 'src/sub' }, true] },
  ])
  expect(operations().filter(row => ['openSession', 'listWorkspaces'].includes(row.method))).toEqual([])
})

test('file read and list forward absolute Host paths and optional --host-id without inventing absent keys', () => {
  const read = run(['file', 'read', 'one', '/host/project/data.bin', '--host-id', 'host-b', '--offset', '6', '--length', '4'])
  expect(read.status, read.stdout + read.stderr).toBe(0)
  expect(body(read)).toMatchObject({ kind: 'ok', value: { absolutePath: '/host/data.bin', offset: 6, encoding: 'base64' } })
  const list = run(['file', 'list', 'one', '/host/project', '--host-id', 'host-b'])
  expect(list.status, list.stdout + list.stderr).toBe(0)
  expect(body(list)).toMatchObject({ kind: 'ok', value: { path: '/host/project', truncated: false } })
  const plainRead = run(['file', 'read', 'one', '/host/project/data.bin'])
  expect(plainRead.status, plainRead.stdout + plainRead.stderr).toBe(0)
  const plainList = run(['file', 'list', 'one', '/host/project'])
  expect(plainList.status, plainList.stdout + plainList.stderr).toBe(0)
  expect(operations()).toEqual([
    { method: 'readFile', args: ['one', { path: '/host/project/data.bin', hostId: 'host-b', range: { offset: 6, length: 4 } }, true] },
    { method: 'listFiles', args: ['one', { path: '/host/project', hostId: 'host-b' }, true] },
    { method: 'readFile', args: ['one', { path: '/host/project/data.bin' }, true] },
    { method: 'listFiles', args: ['one', { path: '/host/project' }, true] },
  ])
  for (const payload of [operations()[2].args[1], operations()[3].args[1]]) {
    expect(payload).not.toHaveProperty('hostId')
  }
})

test('API 1 refuses --host-id before RPC while plain file read and list keep working', () => {
  for (const [args, method] of [
    [['file', 'read', 'one', 'host.bin', '--host-id', 'host-b'], 'readFile'],
    [['file', 'list', 'one', '.', '--host-id', 'host-b'], 'listFiles'],
  ]) {
    const start = scene.calls().length
    const result = run(args, { FIXTURE_API_VERSION: '1' })
    expect(result.status, result.stdout + result.stderr).toBe(4)
    expect(body(result)).toEqual({
      kind: 'unsupported',
      code: 'CTL_SDK_CAPABILITY',
      message: 'Installed Native Client API 1 does not support --host-id; Native API 2 is required.',
    })
    expect(scene.calls().slice(start).map(row => row.method)).toEqual(['attach', 'close'])
    expect(scene.calls().slice(start).filter(row => row.method === method)).toEqual([])
  }
  const read = run(['file', 'read', 'one', 'host.bin'], { FIXTURE_API_VERSION: '1' })
  expect(read.status, read.stdout + read.stderr).toBe(0)
  const list = run(['file', 'list', 'one', '.'], { FIXTURE_API_VERSION: '1' })
  expect(list.status, list.stdout + list.stderr).toBe(0)
  expect(operations()).toEqual([
    { method: 'readFile', args: ['one', { path: 'host.bin' }, true] },
    { method: 'listFiles', args: ['one', { path: '.' }, true] },
  ])
})

test('empty --host-id fails with exit 2 before Host attach for file read and list', () => {
  for (const args of [
    ['file', 'read', 'one', '/host/project/data.bin', '--host-id', ''],
    ['file', 'read', 'one', '/host/project/data.bin', '--host-id', '   '],
    ['file', 'list', 'one', '/host/project', '--host-id', ''],
    ['file', 'list', 'one', '/host/project', '--host-id', '   '],
  ]) {
    const result = run(args)
    expect(result.status, args.join(' ') + '\n' + result.stdout + result.stderr).toBe(2)
    expect(body(result)).toMatchObject({ kind: 'error', code: 'CTL_INVALID_INPUT' })
  }
  expect(scene.calls()).toEqual([])
})

test('file list preserves SDK rejection and availability failure kinds with exact exit codes', () => {
  for (const [mode, exit, expected] of [
    ['rejected', 1, { kind: 'rejected', code: 'workspace/path-outside', message: 'Path is outside the Host workspace' }],
    ['unavailable', 4, { kind: 'unavailable', code: 'NATIVE_FILE_UNAVAILABLE', message: 'Host directory listing is unavailable' }],
    ['stale', 4, { kind: 'stale', code: 'NATIVE_GENERATION_STALE', message: 'Host directory listing is stale' }],
  ]) {
    const result = run(['file', 'list', 'one', 'outside'], { FIXTURE_FILE_LIST: mode })
    expect(result.status, result.stdout + result.stderr).toBe(exit)
    expect(body(result)).toEqual(expected)
  }
  expect(operations().map(row => row.method)).toEqual(['listFiles', 'listFiles', 'listFiles'])
})

test('missing listFiles is an explicit SDK capability refusal while file read stays available', () => {
  const list = run(['file', 'list', 'one', '.'], { FIXTURE_FILE_LIST: 'missing' })
  expect(list.status, list.stdout + list.stderr).toBe(4)
  expect(body(list)).toEqual({ kind: 'unsupported', code: 'CTL_SDK_CAPABILITY', message: 'Installed Native Client does not support listFiles' })
  const read = run(['file', 'read', 'one', 'host.bin'], { FIXTURE_FILE_LIST: 'missing' })
  expect(read.status, read.stdout + read.stderr).toBe(0)
  expect(body(read)).toMatchObject({ kind: 'ok', value: { absolutePath: '/host/data.bin' } })
  expect(operations()).toEqual([{ method: 'readFile', args: ['one', { path: 'host.bin' }, true] }])
  expect(scene.calls().map(row => row.method)).toEqual(['attach', 'close', 'attach', 'readFile', 'close'])
})

test('file list validates Session id and Host path before Host attach', () => {
  for (const args of [
    ['file', 'list', '', '.'], ['file', 'list', '   ', '.'],
    ['file', 'list', 'one', ''], ['file', 'list', 'one', '   '],
  ]) {
    const result = run(args)
    expect(result.status, result.stdout + result.stderr).toBe(2)
  }
  expect(scene.calls()).toEqual([])
})

test('settings uses an original same-root opaque capture, hides it from output and preserves conflict or unverified ACK', () => {
  const get = run(['subagent', 'models', 'get'])
  expect(get.status).toBe(0)
  expect(body(get)).toMatchObject({ kind: 'ok', value: { effective: { enabled: false }, revision: 2, writable: true } })
  expect(body(get).value).not.toHaveProperty('expected')
  const routes = [{ provider: 'p', model: 'm' }]
  const args = ['subagent', 'models', 'set', '--enabled', 'true', '--allowed-models', JSON.stringify(routes)]
  for (const [mode, exit, kind] of [['confirmed', 0, 'confirmed'], ['conflict', 1, 'rejected'], ['unverified', 3, 'accepted-unverified']]) {
    const result = run(args, { FIXTURE_SETTINGS: mode })
    expect(result.status, result.stdout + result.stderr).toBe(exit)
    expect(body(result).kind).toBe(kind)
    if (mode === 'confirmed') {
      expect(body(result).value).toMatchObject({ effective: { enabled: true, allowedModels: routes }, revision: 3 })
      expect(body(result).value).not.toHaveProperty('expected')
    }
    expect(operations().slice(-2)).toEqual([{ method: 'readSubagentModelSettings', args: [true] }, { method: 'setSubagentModelSettings', args: [true, true, routes] }])
  }
  expect(scene.calls().map(row => row.method)).toEqual(['attach', 'readSubagentModelSettings', 'close', ...Array(3).fill(['attach', 'readSubagentModelSettings', 'setSubagentModelSettings', 'close']).flat()])
  expect(run(['subagent', 'models', 'set', '--enabled', 'true', '--allowed-models', '[]']).status).toBe(2)
  expect(operations().filter(row => row.method === 'setSubagentModelSettings')).toHaveLength(3)
})
