import { EventEmitter } from 'node:events'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
// THE MAC'S INPUT HAND (main/mac-bridge.ts), DRY: the real osascript helper
// builds every event and posts none, so this never moves the owner's mouse.
// It proves the JSON-line protocol, the closed vocabulary, and that one bad
// line is refused without knocking the next one out of step.
//
// OPT-IN (COOKREW_MAC_INPUT_TEST=1), like the real-Chrome tests: building
// CGEvents from a process macOS has not trusted can raise the system's
// "control this computer" dialog on the owner's screen, which a routine gate
// must never do.
import { describe, expect, it } from 'vitest'
import { execFileSync, spawn } from 'node:child_process'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { MAC_INPUT_SCRIPT, MacInput, MacLister, macKeyCode, readMacListedApp } from '../src/main/mac-bridge'

describe.skipIf(process.platform !== 'darwin' || process.env.COOKREW_MAC_INPUT_TEST !== '1')('MacInput (dry)', () => {
  it('answers each operation in order, and refuses a malformed one without losing step', async () => {
    const hand = new MacInput({ dry: true })
    try {
      await hand.send({ op: 'ping' })
      await hand.send({ op: 'click', x: 10, y: 10 })
      await hand.send({ op: 'drag', x1: 10, y1: 10, x2: 40, y2: 40, ms: 60 })
      await hand.send({ op: 'scroll', x: 10, y: 10, dx: 0, dy: 120 })
      await hand.send({ op: 'down', x: 10, y: 10 })
      await hand.send({ op: 'move', x: 30, y: 30 })
      await hand.send({ op: 'up', x: 40, y: 40 })
      await hand.send({ op: 'move', x: 30, y: 30 })
      await hand.send({ op: 'key', code: 36 })
      await hand.send({ op: 'type', text: 'hé 你好' })
      await expect(hand.send({ op: 'click', x: Number.NaN, y: 1 })).rejects.toThrow(/refused/)
      await expect(hand.send({ op: 'shell', cmd: 'ls' } as never)).rejects.toThrow(/refused/)
      await hand.send({ op: 'ping' })
    } finally {
      hand.close()
    }
  }, 20_000)
})

describe('macKeyCode', () => {
  it('knows the vocabulary keys and nothing else', () => {
    expect(macKeyCode('return')).toBe(36)
    expect(macKeyCode('escape')).toBe(53)
    expect(macKeyCode('command')).toBeNull()
  })
})

// A locked session gets no event at all. Run on the real helper with only its
// `locked` answer swapped, so this refuses BEFORE any CGEvent exists: nothing
// here can move the owner's mouse or raise the system's question.
describe.skipIf(process.platform !== 'darwin' || process.env.COOKREW_MAC_LOCK_TEST !== '1')('the hand on a locked Mac (real helper)', () => {
  it('refuses every operation that would reach the screen, and still answers a ping', async () => {
    const script = MAC_INPUT_SCRIPT.replace(/const locked = \(\) => \{.*\}\n/, 'const locked = () => true\n')
    expect(script).not.toBe(MAC_INPUT_SCRIPT)
    const hand = new MacInput({ spawnHelper: () => spawn('/usr/bin/osascript', ['-l', 'JavaScript', '-e', script]) as never })
    await expect(hand.send({ op: 'ping' })).resolves.toBeUndefined()
    await expect(hand.send({ op: 'type', text: 'hunter2' })).rejects.toThrow(/locked/)
    await expect(hand.send({ op: 'key', code: 36 })).rejects.toThrow(/locked/)
    await expect(hand.send({ op: 'click', x: 1, y: 1 })).rejects.toThrow(/locked/)
    await expect(hand.send({ op: 'scroll', x: 1, y: 1, dx: 0, dy: 1 })).rejects.toThrow(/locked/)
    await expect(hand.send({ op: 'drag', x1: 1, y1: 1, x2: 2, y2: 2, ms: 60 })).rejects.toThrow(/locked/)
    hand.close()
  })
})

// Runs the real script: it asks who answers for a process and touches no
// permission, so unlike the hand above it can never raise a dialog.
describe('letting the hand go', () => {
  const helper = (): { child: ChildProcessWithoutNullStreams; ended: () => boolean; killed: () => boolean } => {
    const stdin = new EventEmitter() as unknown as { write: () => boolean; end: () => void; on: () => void }
    let ended = false
    let killed = false
    stdin.write = () => true
    stdin.end = () => void (ended = true)
    const child = Object.assign(new EventEmitter(), {
      stdin,
      stdout: Object.assign(new EventEmitter(), { setEncoding: () => undefined }),
      stderr: new EventEmitter(),
      exitCode: null,
      killed: false,
      kill: () => ((killed = true), true)
    }) as unknown as ChildProcessWithoutNullStreams
    return { child, ended: () => ended, killed: () => killed }
  }

  it('closes when nothing is in flight', async () => {
    const h = helper()
    const hand = new MacInput({ spawnHelper: () => h.child })
    const sent = hand.send({ op: 'ping' })
    h.child.stdout.emit('data', 'ok\n')
    await sent
    expect(hand.closeWhenIdle()).toBe(true)
    expect(h.ended()).toBe(true)
  })

  it('never cuts off what is in flight: a password going into a lock screen, say', () => {
    const h = helper()
    const hand = new MacInput({ spawnHelper: () => h.child })
    void hand.send({ op: 'ping' }).catch(() => undefined)
    expect(hand.closeWhenIdle()).toBe(false)
    expect(h.ended()).toBe(false)
    hand.close()
  })

  it('what the old helper does on its way out touches nothing of the new one', async () => {
    const helpers = [helper(), helper()]
    let made = 0
    const hand = new MacInput({ spawnHelper: () => helpers[made++].child })
    const first = hand.send({ op: 'ping' })
    helpers[0].child.stdout.emit('data', 'ok\n')
    await first
    hand.closeWhenIdle()
    const second = hand.send({ op: 'ping' })
    helpers[0].child.emit('exit', 0)
    helpers[1].child.stdout.emit('data', 'ok\n')
    await expect(second).resolves.toBeUndefined()
    hand.close()
  })

  it('close lets an op finish instead of killing it with the mouse button down', () => {
    const h = helper()
    const hand = new MacInput({ spawnHelper: () => h.child })
    void hand.send({ op: 'ping' }).catch(() => undefined)
    hand.close()
    expect(h.ended()).toBe(true)
    expect(h.killed()).toBe(false)
  })
})

// The real helper, and only `ping`, which touches no input. A fake child cannot show this:
// JXA's length is a string, so a comparison with 0 never ended the loop, and it spun a core.
describe.skipIf(process.platform !== 'darwin')('the real helper at the end of its stdin', () => {
  it('leaves by itself', async () => {
    const child = spawn('/usr/bin/osascript', ['-l', 'JavaScript', '-e', MAC_INPUT_SCRIPT])
    const left = new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => resolve(false), 3000)
      child.once('exit', () => {
        clearTimeout(timer)
        resolve(true)
      })
    })
    child.stdout.once('data', () => child.stdin.end())
    child.stdin.write('{"op":"ping"}\n')
    const gone = await left
    child.kill('SIGKILL')
    expect(gone).toBe(true)
  })
})

describe.skipIf(process.platform !== 'darwin')('readMacListedApp', () => {
  it('answers with an app bundle, or with nothing when no app is behind the launch', async () => {
    const answer = await readMacListedApp()
    expect(answer === null || answer.endsWith('.app')).toBe(true)
  })

  // Deterministic: a fake osascript answering like the real one, so the wrapper is tested without asking
  // macOS (whose answer follows how a process was LAUNCHED, not what it is: two Cookrew instances on this Mac
  // resolve differently, and a gate must not depend on that, 2026-11-30).
  it('reads the bundle out of what osascript answers', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'osascript-fake-'))
    const fake = path.join(dir, 'osascript')
    writeFileSync(fake, '#!/bin/sh\nprintf "/Applications/Fake.app/Contents/MacOS/Fake\\n"\n', { mode: 0o755 })
    const before = process.env.COOKREW_OSASCRIPT
    process.env.COOKREW_OSASCRIPT = fake
    try {
      expect(await readMacListedApp(4000, 1)).toBe('/Applications/Fake.app/Contents/MacOS/Fake')
      writeFileSync(fake, '#!/bin/sh\nexit 1\n', { mode: 0o755 })
      expect(await readMacListedApp(4000, 1)).toBeNull()
    } finally {
      if (before === undefined) delete process.env.COOKREW_OSASCRIPT
      else process.env.COOKREW_OSASCRIPT = before
      rmSync(dir, { recursive: true, force: true })
    }
  })

  // Advisory, never a gate: asked of the running app, it answers a bundle when macOS can attribute that launch.
  it('on the running app, answers a .app path or nothing', async () => {
    // pgrep exits 1 when nothing matches — an installed-app run has it, CI has not
    // (0.7.x CI, macos): the throw is the "no app here" answer, not a failure.
    let listed = ''
    try {
      listed = execFileSync('/usr/bin/pgrep', ['-f', '^/Applications/Cookrew.app/Contents/MacOS/Cookrew'], { encoding: 'utf8' })
    } catch {
      return
    }
    const pid = Number(listed.trim().split('\n')[0])
    if (!Number.isSafeInteger(pid) || pid <= 0) return
    const answer = await readMacListedApp(4000, pid)
    if (answer !== null) expect(answer).toMatch(/^\/.+\.app$/)
  })

  it('reads the path macOS keeps, not the pid: once the launcher has gone the pid names this process, and TCC still asks about the launcher', () => {
    const source = readFileSync('src/main/mac-bridge.ts', 'utf8')
    expect(source).toContain('responsibility_get_responsible_for_pid')
    expect(source).not.toContain('responsibility_get_pid_responsible_for_pid')
  })
})

// The window list is asked of a helper that stays: one list a line, in order.
describe('the list helper that stays', () => {
  const helper = (): { child: ChildProcessWithoutNullStreams; asked: () => number; ended: () => boolean; say: (line: string) => void } => {
    let asked = 0
    let ended = false
    const stdin = Object.assign(new EventEmitter(), { write: () => ((asked += 1), true), end: () => void (ended = true) })
    const stdout = Object.assign(new EventEmitter(), { setEncoding: () => undefined })
    const child = Object.assign(new EventEmitter(), { stdin, stdout, stderr: new EventEmitter(), exitCode: null, killed: false, kill: () => true, unref: () => undefined })
    return { child: child as unknown as ChildProcessWithoutNullStreams, asked: () => asked, ended: () => ended, say: (line) => void stdout.emit('data', `${line}\n`) }
  }
  const one = { displays: [{ index: 1, id: 1, x: 0, y: 0, width: 1728, height: 1117 }], windows: [] }

  it('answers each ask with the next line, from one helper', async () => {
    const helpers = [helper()]
    let made = 0
    const lister = new MacLister(() => helpers[made++].child)
    const first = lister.list()
    const second = lister.list()
    helpers[0].say(JSON.stringify(one))
    helpers[0].say(JSON.stringify({ ...one, windows: [{ id: 7, pid: 1, app: 'Safari', title: '', x: 0, y: 0, width: 100, height: 100 }] }))
    expect((await first).windows).toHaveLength(0)
    expect((await second).windows).toHaveLength(1)
    expect(made).toBe(1)
    expect(helpers[0].asked()).toBe(2)
    lister.close()
    expect(helpers[0].ended()).toBe(true)
  })

  it('a helper whose displays changed is let go, and the next ask starts another', async () => {
    const helpers = [helper(), helper()]
    let made = 0
    const lister = new MacLister(() => helpers[made++].child)
    const first = lister.list()
    const behind = lister.list()
    helpers[0].say('stale')
    await expect(first).rejects.toThrow(/displays changed/)
    await expect(behind).rejects.toThrow(/leaving/)
    expect(helpers[0].ended()).toBe(true)
    const next = lister.list()
    helpers[1].say(JSON.stringify(one))
    expect((await next).displays).toHaveLength(1)
    expect(made).toBe(2)
    lister.close()
  })

  it('a helper that stops, or says nothing in time, fails what waits on it', async () => {
    const helpers = [helper(), helper()]
    let made = 0
    const lister = new MacLister(() => helpers[made++].child)
    const first = lister.list()
    helpers[0].child.emit('exit', 1)
    await expect(first).rejects.toThrow(/stopped/)
    await expect(lister.list(20)).rejects.toThrow(/in time/)
    lister.close()
  })
})
