import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

/**
 * A PRUNE NEVER TAKES THE BUILD A RUNNING SANDBOX BOOTED FROM (2026-12-20).
 * A sandbox reads its disk from that build for as long as it lives. Two
 * running sandboxes lost theirs to a prune that kept only the newest build of
 * each template: I/O errors, the app in them dead for good. The builds of the
 * running sandboxes stay, and with no list of them nothing is removed.
 */
const SCRIPT = path.resolve('sandbox/host/template-prune.py')
const python = spawnSync('python3', ['--version']).status === 0

const OLD = '11111111-1111-4111-8111-111111111111' // superseded, nobody runs on it
const BOOT = '22222222-2222-4222-8222-222222222222' // superseded, a sandbox booted from it
const PARENT = '33333333-3333-4333-8333-333333333333' // a layer BOOT's header names
const NEWEST = '44444444-4444-4444-8444-444444444444' // the template's newest
const ENV = 'sdq3gsv6gmhj9j63bpvj'
const at = (hhmm: string): number => Date.parse(`2026-12-20T${hhmm}:00Z`) / 1000

const made: string[] = []
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function host(extra: { vms?: number } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'prune-'))
  made.push(dir)
  const root = path.join(dir, 'templates')
  const long = new Date(Date.now() - 3 * 3600_000)
  for (const id of [OLD, BOOT, PARENT, NEWEST]) {
    mkdirSync(path.join(root, id), { recursive: true })
    writeFileSync(path.join(root, id, 'rootfs.ext4'), 'x'.repeat(4096))
    writeFileSync(path.join(root, id, 'rootfs.ext4.header'), id === BOOT ? `parent ${PARENT}` : 'no parent')
    utimesSync(path.join(root, id), long, long)
  }
  const fixture = path.join(dir, 'fixture.json')
  writeFileSync(
    fixture,
    JSON.stringify({
      builds: [
        { id: OLD, env: ENV, finished: at('04:07') },
        { id: BOOT, env: ENV, finished: at('07:37') },
        { id: NEWEST, env: ENV, finished: at('08:49') }
      ],
      seeds: [NEWEST],
      open: [],
      vms: extra.vms ?? 1
    })
  )
  const running = path.join(dir, 'running.json')
  writeFileSync(running, JSON.stringify([{ sandboxId: 'ihx0', templateId: ENV, startedAt: '2026-12-20T07:39:35.420Z' }]))
  const run = (...args: string[]) => {
    const done = spawnSync('python3', ['-I', SCRIPT, ...args], { env: { ...process.env, E2B_PRUNE_ROOT: root, E2B_PRUNE_FIXTURE: fixture }, encoding: 'utf8' })
    return { code: done.status, out: done.stdout + done.stderr }
  }
  const left = () => [OLD, BOOT, PARENT, NEWEST].filter((id) => existsSync(path.join(root, id)))
  return { dir, running, run, left }
}

// The script runs on the sandbox host, a Linux machine: it counts disk blocks, which Windows does not.
describe.skipIf(!python || process.platform === 'win32')('sandbox/host/template-prune.py', () => {
  it('keeps the build a running sandbox booted from, and what its header names; the unused old one goes', () => {
    const h = host()
    const done = h.run('--running', h.running, '--apply')
    expect(done.code).toBe(0)
    expect(h.left()).toEqual([BOOT, PARENT, NEWEST])
    expect(done.out).toContain(`their builds kept: ${BOOT}`)
    expect(done.out).toContain('removed 1')
  })

  it('removes nothing without --apply', () => {
    const h = host()
    expect(h.run('--running', h.running).out).toContain('would remove 1')
    expect(h.left()).toHaveLength(4)
  })

  it('removes nothing when it is not told the running sandboxes', () => {
    const h = host()
    const done = h.run('--apply')
    expect(done.code).toBe(2)
    expect(done.out).toContain('nothing removed')
    expect(h.left()).toHaveLength(4)
  })

  it('removes nothing when the list cannot be read', () => {
    const h = host()
    for (const bad of ['', 'not json', '{"items":[]}', '[{"sandboxId":"x"}]', '[{"templateId":"sdq3gsv6gmhj9j63bpvj","startedAt":"soon"}]']) {
      writeFileSync(h.running, bad)
      expect(h.run('--running', h.running, '--apply').code).toBe(2)
    }
    expect(h.run('--running', path.join(h.dir, 'absent.json'), '--apply').code).toBe(2)
    expect(h.left()).toHaveLength(4)
  })

  it('removes nothing when more VMs run on the host than the list names', () => {
    const h = host({ vms: 2 })
    const done = h.run('--running', h.running, '--apply')
    expect(done.code).toBe(2)
    expect(done.out).toContain('2 VMs run on this host and the list names 1')
    expect(h.left()).toHaveLength(4)
  })

  it('with no sandbox running, keeps only each template’s newest', () => {
    const h = host({ vms: 0 })
    writeFileSync(h.running, '[]')
    expect(h.run('--running', h.running, '--apply').code).toBe(0)
    expect(h.left()).toEqual([NEWEST])
  })

  it('a sandbox started as a build finished keeps that build and the one before it', () => {
    const h = host()
    writeFileSync(h.running, JSON.stringify([{ sandboxId: 'edge', templateId: ENV, startedAt: '2026-12-20T07:36:30Z' }]))
    expect(h.run('--running', h.running, '--apply').code).toBe(0)
    expect(h.left()).toEqual([OLD, BOOT, PARENT, NEWEST])
  })
})

describe('sandbox/host/template-follow.sh · prune', () => {
  const follow = readFileSync('sandbox/host/template-follow.sh', 'utf8')

  it('lists the running sandboxes first and prunes only with that list', () => {
    const list = follow.indexOf('node template-running.mjs')
    const prune = follow.indexOf('template-prune.py" --running "$list" --apply')
    expect(list).toBeGreaterThan(-1)
    expect(prune).toBeGreaterThan(list)
    expect(follow).toContain('prune skipped: the running sandboxes could not be listed')
    expect(follow).not.toContain('e2b-prune.py')
    // The list and the log are root's files: a redirection inside the user's shell cannot write them (the first run skipped every prune).
    expect(follow).toContain('node template-running.mjs" >"$list" 2>>"$SHIP/prune-follow.log"')
  })

  it('tries a failed version three times, and waits without a mark when huge pages are short', () => {
    expect(follow).toContain('TRIES=3')
    expect(follow).toContain('[ "$tries" -lt "$TRIES" ] || exit 0')
    expect(follow).toContain('echo "$V $((tries + 1))" >"$SHIP/follow.failed"')
    const wait = follow.indexOf('huge pages free, a build needs')
    expect(wait).toBeGreaterThan(-1)
    expect(wait).toBeLessThan(follow.indexOf("build '--alias cookrew-device-test' test"))
    expect(follow.slice(wait, wait + 80)).toContain('exit 0')
  })

  it('is installed with the prune and the lister beside it', () => {
    const install = readFileSync('sandbox/host/install-follow.sh', 'utf8')
    expect(install).toContain('template-prune.py')
    expect(install).toContain('template-running.mjs')
    expect(() => execFileSync('bash', ['-n', 'sandbox/host/template-follow.sh'])).not.toThrow()
  })
})
