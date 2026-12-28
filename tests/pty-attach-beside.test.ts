// A SESSION WHOSE PANE COMES UP BESIDE THE MAIN THREAD (pty.ts · startAttach).
// The session is there at once for everyone who holds it; its attach client
// comes when the backend says the agent is up; what was written meanwhile
// reaches the pane in order and never before; a boot that fails is a death the
// card can explain, and a detach during the boot attaches nothing.
import { beforeEach, describe, expect, it, vi } from 'vitest'

interface Spawned {
  file: string
  cols: number
  rows: number
  writes: string[]
  killed: number
  /** The client's output, and its end. */
  draw: (data: string) => void
  end: (exitCode: number) => void
}
const spawned: Spawned[] = []

vi.mock('node-pty', () => ({
  default: {
    spawn: (file: string, _args: string[], options: { cols: number; rows: number }) => {
      const child: Spawned = { file, cols: options.cols, rows: options.rows, writes: [], killed: 0, draw: () => undefined, end: () => undefined }
      spawned.push(child)
      return {
        pid: 4242,
        write: (data: string) => void child.writes.push(data),
        resize: () => undefined,
        kill: () => void (child.killed += 1),
        onData: (heard: (data: string) => void) => void (child.draw = heard),
        onExit: (heard: (e: { exitCode: number }) => void) => void (child.end = (exitCode) => heard({ exitCode }))
      }
    }
  }
}))

import { waitForReady } from '../src/main/ask'
import { StepsStopped } from '../src/main/herdr-steps'
import { PtySession, setBackends, setMultiplexer } from '../src/main/pty'
import type { AttachSpawn, AttachSpec, AttachWatch, Multiplexer, PaneCardInfo } from '../src/main/multiplexer'

const base = {
  id: 'fake',
  capabilities: { persistsAcrossRestart: true, copyModeSearch: false, wheelScrollback: false, agentLifecycle: false },
  available: () => true,
  sessionExists: () => false,
  ensureSession: () => undefined,
  attachSpawn: () => ({ file: '/bin/inline', args: [], env: {} }),
  killSession: () => undefined,
  listSessions: () => [],
  scrollState: () => ({ scrollRow: null, historySize: null }),
  jumpToText: () => undefined,
  exitCopyMode: () => undefined,
  panePid: () => null,
  paneLaunch: () => null,
  reloadConfig: () => undefined
}

/** A backend that brings sessions up beside the main thread, one call at a time, when the test says. */
function besideBackend() {
  const boots: Array<{ spec: AttachSpec; watch: AttachWatch & { recovering?: boolean }; up: (spawn?: AttachSpawn) => void; fail: (error: unknown) => void }> = []
  const mux = {
    ...base,
    prepareAttach: (spec: AttachSpec, watch: AttachWatch & { recovering?: boolean } = {}) =>
      new Promise<AttachSpawn>((resolve, reject) => {
        boots.push({ spec, watch, up: (spawn = { file: '/bin/beside', args: [], env: {} }) => resolve(spawn), fail: reject })
      })
  } as unknown as Multiplexer
  return { mux, boots }
}

function session(mux: Multiplexer): PtySession {
  setMultiplexer(mux)
  setBackends([])
  return new PtySession({ terminalId: 'term-1', command: 'claude', cwd: '/tmp', socketPath: '/tmp/cookrew-test.sock', cliDir: '/tmp' })
}

const drawn = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 20))
const turn = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))

beforeEach(() => {
  spawned.length = 0
})

describe('a session whose pane comes up beside the main thread', () => {
  it('is there at once; what is written meanwhile reaches the pane in order, once its attach is up', async () => {
    const { mux, boots } = besideBackend()
    const s = session(mux)
    expect(s.attaching).toBe(true)
    expect(spawned).toEqual([])
    expect(s.pid).toBeNull()
    const inputs: string[] = []
    s.on('input', (data: string) => inputs.push(data))
    s.write('one')
    s.writeFromOwner('two')
    let up: boolean | null = null
    void s.whenAttached().then((answer) => (up = answer))
    await turn()
    expect(spawned).toEqual([])
    expect(up).toBeNull()
    // The writers were told as they wrote: only the pane waits.
    expect(inputs).toEqual(['one', 'two'])

    boots[0].up()
    await turn()
    expect(spawned.map((child) => child.file)).toEqual(['/bin/beside'])
    expect(up).toBe(true)
    expect(s.attaching).toBe(false)
    // Its terminal is still being set up: a Ctrl-U or a backspace now would edit an empty line there and be
    // lost, and mode switches are no picture yet (2026-12-29).
    spawned[0].draw('\x1b[?1049h\x1b[?1000l')
    await drawn()
    expect(spawned[0].writes).toEqual([])
    spawned[0].draw('\x1b[2J\x1b[1;1H⏺ ready')
    await drawn()
    expect(spawned[0].writes).toEqual(['one', 'two'])
    s.write('three')
    expect(spawned[0].writes).toEqual(['one', 'two', 'three'])
    expect(await s.whenAttached()).toBe(true)
    s.dispose()
  })

  it('keeps the Enter of held words away from them, and lets keys through to a pane that draws nothing', async () => {
    const { mux, boots } = besideBackend()
    const s = session(mux)
    boots[0].up()
    await turn()
    vi.useFakeTimers()
    try {
      s.write('words of a prompt')
      s.write('\r')
      s.write('more')
      vi.advanceTimersByTime(5)
      expect(spawned[0].writes).toEqual([])
    } finally {
      vi.useRealTimers()
    }
    spawned[0].draw('⏺ ready')
    await drawn()
    expect(spawned[0].writes).toEqual(['words of a prompt'])
    await new Promise((resolve) => setTimeout(resolve, 220))
    expect(spawned[0].writes).toEqual(['words of a prompt', '\r', 'more'])
    s.dispose()

    vi.useFakeTimers()
    try {
      const blank = besideBackend()
      const quiet = session(blank.mux)
      blank.boots[0].up()
      await vi.advanceTimersByTimeAsync(10)
      quiet.write('\x15')
      expect(spawned[1].writes).toEqual([])
      await vi.advanceTimersByTimeAsync(3_000)
      expect(spawned[1].writes).toEqual(['\x15'])
      quiet.dispose()
    } finally {
      vi.useRealTimers()
    }
  })

  it('says whether the pane was there as soon as the backend knows, before the attach', async () => {
    const { mux, boots } = besideBackend()
    const s = session(mux)
    const heard: boolean[] = []
    s.whenPaneKnown((reattached) => heard.push(reattached))
    expect(heard).toEqual([])
    boots[0].watch.found?.(true)
    expect(heard).toEqual([true])
    expect(s.reattached).toBe(true)
    expect(spawned).toEqual([])
    s.whenPaneKnown((reattached) => heard.push(reattached))
    expect(heard).toEqual([true, true])
    s.dispose()
  })

  it('attaches at the size it was last given, and wears the card it has now', async () => {
    const { mux, boots } = besideBackend()
    const s = session(mux)
    s.resize(140, 50)
    const card: PaneCardInfo = { terminalId: 'term-1', title: 'Renamed', agent: 'Renamed', workspace: 'W', cwd: '/tmp' }
    s.rebindCard(card)
    expect(boots[0].watch.card?.()).toBe(card)
    boots[0].up()
    await turn()
    expect({ cols: spawned[0].cols, rows: spawned[0].rows }).toEqual({ cols: 140, rows: 50 })
    s.dispose()
  })

  it('detached while it comes up: nothing is attached, and nothing held is typed', async () => {
    const { mux, boots } = besideBackend()
    const s = session(mux)
    s.write('never typed')
    const exits: number[] = []
    const lost: string[][] = []
    s.on('exit', (code: number) => exits.push(code))
    s.on('unsent', (chunks: string[]) => lost.push(chunks))
    s.dispose()
    expect(lost).toEqual([['never typed']])
    expect(await s.whenAttached()).toBe(false)
    boots[0].up()
    await turn()
    expect(spawned).toEqual([])
    expect(exits).toEqual([])
  })

  it('a boot that fails is a death with its reason, not a detach', async () => {
    const { mux, boots } = besideBackend()
    const s = session(mux)
    const seen: Array<{ code: number; disposed: boolean; why: unknown }> = []
    s.on('exit', (code: number) => seen.push({ code, disposed: s.wasDisposed, why: s.attachError }))
    const why = new Error("herdr could not create a pane for 'cookrew_term-1'")
    boots[0].fail(why)
    await turn()
    expect(seen).toEqual([{ code: 1, disposed: false, why }])
    expect(s.wasDisposed).toBe(true)
    expect(await s.whenAttached()).toBe(false)
    expect(spawned).toEqual([])
  })

  it('a boot the backend stopped because the app is closing is a detach', async () => {
    const { mux, boots } = besideBackend()
    const s = session(mux)
    const seen: Array<{ disposed: boolean; why: unknown }> = []
    s.on('exit', () => seen.push({ disposed: s.wasDisposed, why: s.attachError }))
    boots[0].fail(new StepsStopped())
    await turn()
    expect(seen).toEqual([{ disposed: true, why: null }])
  })

  it('is not judged ready by its empty screen: readiness waits for the attach', async () => {
    const { mux, boots } = besideBackend()
    const s = session(mux)
    let ready: boolean | null = null
    void waitForReady(s, { minMs: 0, quietMs: 0, pollMs: 1, timeoutMs: 50 }).then((answer) => (ready = answer))
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(ready).toBeNull()
    boots[0].up()
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(ready).toBe(true)
    s.dispose()
  })
})

describe('COOKREW_BOOT_INLINE=1', () => {
  it('brings a session up inline on a backend that could do it beside the main thread', () => {
    const { mux, boots } = besideBackend()
    process.env.COOKREW_BOOT_INLINE = '1'
    try {
      const s = session(mux)
      expect(boots).toEqual([])
      expect(spawned.map((child) => child.file)).toEqual(['/bin/inline'])
      expect(s.attaching).toBe(false)
      s.dispose()
    } finally {
      delete process.env.COOKREW_BOOT_INLINE
    }
  })
})

describe('a backend whose attach is free', () => {
  it('attaches inline, exactly as before', () => {
    const s = session({ ...base, sessionExists: () => true } as unknown as Multiplexer)
    expect(spawned.map((child) => child.file)).toEqual(['/bin/inline'])
    expect(s.attaching).toBe(false)
    const heard: boolean[] = []
    s.whenPaneKnown((reattached) => heard.push(reattached))
    expect(heard).toEqual([true])
    s.write('now')
    expect(spawned[0].writes).toEqual(['now'])
    s.dispose()
  })
})
