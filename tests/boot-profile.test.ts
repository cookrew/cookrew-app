import { mkdirSync, mkdtempSync, promises as fsp, readFileSync, readdirSync, rmSync, writeFileSync, existsSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  BOOT_PROFILE_ASK,
  BOOT_PROFILE_OUT,
  bootProfileSeconds,
  profileBootIfAsked,
  type ProfilerSession
} from '../src/main/daemon/boot-profile'

/** A session that answers every method at once and writes down what it was asked, in order. */
function fakeSession(asked: string[], fails: ReadonlySet<string> = new Set()): ProfilerSession {
  return {
    connect: () => void asked.push('connect'),
    disconnect: () => void asked.push('disconnect'),
    post: (method, _params, done) => {
      asked.push(method)
      if (fails.has(method)) done(new Error(`${method} refused`))
      else done(null, method === 'Profiler.stop' ? { profile: { nodes: [{ id: 1 }], samples: [1], timeDeltas: [1000] } } : {})
    }
  }
}

describe('bootProfileSeconds: what the asking file wants', () => {
  it('is null when no file asks', () => {
    expect(bootProfileSeconds(null)).toBeNull()
  })

  it('is five seconds for an empty file and for words that are no number', () => {
    expect(bootProfileSeconds('')).toBe(5)
    expect(bootProfileSeconds('\n')).toBe(5)
    expect(bootProfileSeconds('yes')).toBe(5)
    expect(bootProfileSeconds('0')).toBe(5)
    expect(bootProfileSeconds('-3')).toBe(5)
  })

  it('is the number the file names, within one and twenty seconds', () => {
    expect(bootProfileSeconds('8\n')).toBe(8)
    expect(bootProfileSeconds('0.2')).toBe(1)
    expect(bootProfileSeconds('600')).toBe(20)
  })
})

describe('profileBootIfAsked', () => {
  it('does nothing when no file asks: no session is made, nothing is removed', async () => {
    const asked: string[] = []
    const started = await profileBootIfAsked({
      home: '/home/cookrew',
      read: () => null,
      remove: () => void asked.push('remove'),
      session: () => {
        asked.push('session')
        return fakeSession(asked)
      },
      later: () => void asked.push('later')
    })
    expect(started).toBe(false)
    expect(asked).toEqual([])
  })

  it('removes the asking file, then starts the profiler, and resolves once it runs', async () => {
    const asked: string[] = []
    const read: string[] = []
    const waits: number[] = []
    const started = await profileBootIfAsked({
      home: '/home/cookrew',
      read: (file) => {
        read.push(file)
        return '3'
      },
      remove: (file) => void asked.push(`remove ${file}`),
      session: () => fakeSession(asked),
      later: (_stop, ms) => void waits.push(ms),
      write: async () => undefined
    })
    expect(started).toBe(true)
    expect(read).toEqual([path.join('/home/cookrew', BOOT_PROFILE_ASK)])
    expect(asked).toEqual([
      `remove ${path.join('/home/cookrew', BOOT_PROFILE_ASK)}`,
      'connect',
      'Profiler.enable',
      'Profiler.setSamplingInterval',
      'Profiler.start'
    ])
    expect(waits).toEqual([3000])
  })

  it("writes the profiler's own answer beside the asking file when the seconds are over, and lets the session go", async () => {
    const asked: string[] = []
    const written: { file: string; body: string }[] = []
    let stop: (() => void) | null = null
    let done: () => void = () => undefined
    const wrote = new Promise<void>((resolve) => {
      done = resolve
    })
    await profileBootIfAsked({
      home: '/home/cookrew',
      read: () => '',
      remove: () => undefined,
      session: () => fakeSession(asked),
      later: (run) => {
        stop = run
      },
      write: async (file, body) => {
        written.push({ file, body })
        done()
      }
    })
    expect(written).toEqual([])
    ;(stop as unknown as () => void)()
    await wrote
    await new Promise((resolve) => setImmediate(resolve))
    expect(written).toHaveLength(1)
    expect(written[0].file).toBe(path.join('/home/cookrew', BOOT_PROFILE_OUT))
    expect(JSON.parse(written[0].body)).toEqual({ nodes: [{ id: 1 }], samples: [1], timeDeltas: [1000] })
    expect(asked.slice(-2)).toEqual(['Profiler.stop', 'disconnect'])
  })

  it('a profiler that cannot start is said and is no reason to stop a start', async () => {
    const asked: string[] = []
    const said: string[] = []
    const started = await profileBootIfAsked({
      home: '/home/cookrew',
      read: () => '',
      remove: () => undefined,
      session: () => fakeSession(asked, new Set(['Profiler.start'])),
      later: () => void asked.push('later'),
      log: (message) => void said.push(message)
    })
    expect(started).toBe(false)
    expect(asked).not.toContain('later')
    expect(said).toHaveLength(1)
    expect(said[0]).toContain('could not start')
  })

  describe('with the real profiler and a real home', () => {
    let home: string | null = null
    afterEach(() => {
      if (home !== null) rmSync(home, { recursive: true, force: true })
      home = null
    })

    it('profiles what runs after it, once: the asking file is gone and the profile is a private file of function names', async () => {
      home = mkdtempSync(path.join(tmpdir(), 'cookrew-boot-profile-'))
      writeFileSync(path.join(home, BOOT_PROFILE_ASK), '1')
      let stop: (() => void) | null = null
      const started = await profileBootIfAsked({
        home,
        later: (run) => {
          stop = run
        }
      })
      expect(started).toBe(true)
      expect(existsSync(path.join(home, BOOT_PROFILE_ASK))).toBe(false)
      // Something for the profiler to see.
      const busyUntil = performance.now() + 30
      let spins = 0
      while (performance.now() < busyUntil) spins += 1
      expect(spins).toBeGreaterThan(0)
      ;(stop as unknown as () => void)()
      const out = path.join(home, BOOT_PROFILE_OUT)
      for (let tries = 0; tries < 200 && !existsSync(out); tries += 1) await new Promise((resolve) => setTimeout(resolve, 10))
      const profile = JSON.parse(readFileSync(out, 'utf8')) as { nodes: { callFrame: { functionName: string } }[]; samples: number[] }
      expect(profile.nodes.length).toBeGreaterThan(0)
      expect(profile.samples.length).toBeGreaterThan(0)
      expect(typeof profile.nodes[0].callFrame.functionName).toBe('string')
      if (process.platform !== 'win32') expect(statSync(out).mode & 0o777).toBe(0o600)
      // The second start finds no asking file.
      expect(await profileBootIfAsked({ home, later: () => undefined })).toBe(false)
    })
  })

  describe('the file it writes, in a real home', () => {
    const PROFILE = JSON.stringify({ nodes: [{ id: 1 }], samples: [1], timeDeltas: [1000] })
    let home: string | null = null
    afterEach(() => {
      vi.restoreAllMocks()
      if (home !== null) rmSync(home, { recursive: true, force: true })
      home = null
    })

    /** Asks for a profile in a new home, starts it on a session that answers at once, and returns what ends it. */
    async function started(log: (message: string) => void, before: (home: string) => void = () => undefined): Promise<{ home: string; stop: () => void }> {
      const dir = mkdtempSync(path.join(tmpdir(), 'cookrew-boot-profile-'))
      home = dir
      writeFileSync(path.join(dir, BOOT_PROFILE_ASK), '1')
      before(dir)
      let stop: (() => void) | null = null
      await profileBootIfAsked({ home: dir, session: () => fakeSession([]), later: (run) => void (stop = run), log })
      return { home: dir, stop: stop as unknown as () => void }
    }

    it('is under its name only once it is whole: the body is down under another name beside it, then moved in', async () => {
      const said: string[] = []
      const run = await started((message) => void said.push(message))
      const out = path.join(run.home, BOOT_PROFILE_OUT)
      const moved: { from: string; held: string; there: boolean }[] = []
      let done: () => void = () => undefined
      const movedIn = new Promise<void>((resolve) => {
        done = resolve
      })
      const rename = fsp.rename.bind(fsp)
      vi.spyOn(fsp, 'rename').mockImplementation(async (from, to) => {
        if (String(to) === out) moved.push({ from: String(from), held: readFileSync(String(from), 'utf8'), there: existsSync(out) })
        await rename(from, to)
        done()
      })
      // Whoever waits for the name finds it only after the move: a body written straight under it never moves.
      const named = (async (): Promise<boolean> => {
        for (let tries = 0; tries < 200 && !existsSync(out); tries += 1) await new Promise((resolve) => setTimeout(resolve, 5))
        return existsSync(out)
      })()
      run.stop()
      expect(await named).toBe(true)
      expect(moved).toHaveLength(1)
      await movedIn
      expect(path.dirname(moved[0].from)).toBe(run.home)
      expect(moved[0].from).not.toBe(out)
      expect(moved[0].held).toBe(PROFILE)
      expect(moved[0].there).toBe(false)
      expect(readFileSync(out, 'utf8')).toBe(PROFILE)
      expect(readdirSync(run.home)).toEqual([BOOT_PROFILE_OUT])
      expect(said).toEqual([])
    })

    it('that cannot be written is said, and nothing half-written is left beside it', async () => {
      let done: () => void = () => undefined
      const told = new Promise<void>((resolve) => {
        done = resolve
      })
      const said: string[] = []
      // A folder stands where the profile goes: nothing can be moved in over it.
      const run = await started(
        (message) => {
          said.push(message)
          done()
        },
        (dir) => mkdirSync(path.join(dir, BOOT_PROFILE_OUT))
      )
      run.stop()
      await told
      expect(said).toHaveLength(1)
      expect(said[0]).toContain('was not written')
      expect(readdirSync(run.home)).toEqual([BOOT_PROFILE_OUT])
      expect(statSync(path.join(run.home, BOOT_PROFILE_OUT)).isDirectory()).toBe(true)
    })
  })
})
