import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'

const runner = `import base64
import errno
import json
import os
import pty
import selectors
import subprocess
import sys
import tty

request_path = sys.argv[1]
with open(request_path, 'r', encoding='utf-8') as handle:
    request = json.load(handle)

masters = []
slaves = []
for _ in range(3):
    master, slave = pty.openpty()
    tty.setraw(slave)
    masters.append(master)
    slaves.append(slave)

process = subprocess.Popen(
    request['argv'],
    cwd=request['cwd'],
    env=request['env'],
    stdin=slaves[0],
    stdout=slaves[1],
    stderr=slaves[2],
    close_fds=True,
)
for slave in slaves:
    os.close(slave)

chunks = {1: bytearray(), 2: bytearray()}
selector = selectors.DefaultSelector()
readers = []
for fd, slot in [(masters[1], 1), (masters[2], 2)]:
    os.set_blocking(fd, False)
    selector.register(fd, selectors.EVENT_READ, slot)
    readers.append(fd)

timed_out = False
while readers:
    events = selector.select(timeout=0.05)
    for key, _ in events:
        try:
            chunk = os.read(key.fd, 65536)
        except OSError as error:
            if error.errno == errno.EIO:
                chunk = b''
            else:
                raise
        if chunk:
            chunks[key.data].extend(chunk)
        else:
            selector.unregister(key.fd)
            readers.remove(key.fd)
    if process.poll() is not None and not events:
        if not timed_out:
            try:
                process.wait(timeout=0.2)
            except subprocess.TimeoutExpired:
                process.kill()
                timed_out = True

if process.poll() is None:
    try:
        process.wait(timeout=request.get('timeout', 30))
    except subprocess.TimeoutExpired:
        process.kill()
        process.wait()
        timed_out = True

for master in masters:
    try:
        os.close(master)
    except OSError:
        pass

json.dump({
    'status': process.returncode,
    'timedOut': timed_out,
    'pid': process.pid,
    'stdout': base64.b64encode(bytes(chunks[1])).decode(),
    'stderr': base64.b64encode(bytes(chunks[2])).decode(),
}, sys.stdout)
`

export const ptyPlatformSupported = process.platform !== 'win32'

export function runInPty(argv, { env = process.env, cwd = process.cwd(), timeout = 30_000 } = {}) {
  if (!ptyPlatformSupported) throw new Error('POSIX PTY helper is unavailable on Windows')
  const parent = resolve('.ctl-test')
  mkdirSync(parent, { recursive: true, mode: 0o700 })
  const dir = mkdtempSync(join(parent, 'pty-'))
  try {
    const runnerPath = join(dir, 'pty-runner.py')
    const requestPath = join(dir, 'request.json')
    writeFileSync(runnerPath, runner)
    const cleanEnv = Object.fromEntries(Object.entries(env).filter(([, value]) => value !== undefined))
    writeFileSync(requestPath, JSON.stringify({ argv, env: cleanEnv, cwd, timeout: Math.ceil(timeout / 1000) }))
    const result = spawnSync('python3', [runnerPath, requestPath], { encoding: 'utf8', timeout: timeout + 10_000 })
    if (result.error) throw result.error
    if (result.status !== 0) throw new Error('PTY helper failed: ' + result.stderr)
    const parsed = JSON.parse(result.stdout)
    return {
      status: parsed.status,
      timedOut: parsed.timedOut,
      pid: parsed.pid,
      stdout: Buffer.from(parsed.stdout, 'base64').toString('utf8'),
      stderr: Buffer.from(parsed.stderr, 'base64').toString('utf8'),
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
