// A BOOT BESIDE THE MAIN THREAD (herdr-steps.ts): the same steps as the boot
// that waits, with nothing forked on the main thread; one terminal at a time
// picks its pane; an ended session's boot stops and takes its pane with it; a
// herdr that stops answering decides nothing; the native prompt waits its turn.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BOOT_CHILDREN_AT_ONCE, BOOT_STEP_MS, HerdrHostMultiplexer, HerdrSilent, type AsyncCliRunner } from '../src/main/herdr-host-multiplexer'
import { submitViaHerdr } from '../src/main/herdr-agent-wait'
import { StepsStopped } from '../src/main/herdr-steps'
import type { AttachSpec, CommandRunner } from '../src/main/multiplexer'

vi.mock('../src/main/herdr-agent-wait', () => ({
  waitForAgentState: vi.fn(async () => true),
  submitViaHerdr: vi.fn(async () => 'submitted' as const),
  promptViaHerdr: vi.fn(async () => 'done' as const)
}))

const CLI = mkdtempSync(path.join(tmpdir(), 'cookrew-boot-'))

const spec = (name: string): AttachSpec => ({
  sessionName: name,
  command: 'claude --permission-mode bypassPermissions',
  shell: '/bin/zsh',
  terminalId: name,
  socketPath: '/tmp/sock',
  cliDir: CLI,
  path: `${CLI}:/usr/bin`,
  cwd: '/work/repo',
  card: { terminalId: name, title: name, agent: `Card ${name}`, workspace: 'W', cwd: '/work/repo' }
})
const SPEC = spec('cookrew_abc')

type Runs = 'shell' | 'booting' | 'agent'
interface Pane {
  pane_id: string
  label: string | null
  agent?: string
  workspace_id?: string
}

/** A herdr that keeps panes and answers the boot's questions; every call is written down in order. */
class FakeHerdr {
  readonly calls: string[] = []
  panes: Pane[]
  private readonly runs = new Map<string, Runs>()
  private readonly typed = new Set<string>()
  private readonly known = new Set<string>()
  private made = 0
  /** Boot lines a shell still in its rc eats before one takes. */
  eats = 0

  constructor(panes: Array<Pane & { runs?: Runs }> = []) {
    this.panes = panes.map(({ runs, ...pane }) => {
      this.runs.set(pane.pane_id, runs ?? 'shell')
      if (runs === 'agent') this.known.add(pane.pane_id)
      return pane
    })
  }

  private pidOf(id: string): number {
    return 1000 + Number(id.split('p').pop())
  }

  private make(): Pane {
    this.made += 1
    const pane = { pane_id: `w1:p${90 + this.made}`, label: null, workspace_id: 'w1' }
    this.panes.push(pane)
    this.runs.set(pane.pane_id, 'shell')
    return pane
  }

  private pane(id: string): Pane {
    const pane = this.panes.find((p) => p.pane_id === id)
    if (!pane) throw new Error('pane_not_found')
    return pane
  }

  answer(file: string, args: readonly string[]): string {
    this.calls.push(`${file} ${args.join(' ')}`)
    const reply = (result: unknown): string => JSON.stringify({ id: 'cli', result })
    if (file === 'ps') {
      const pane = this.panes.find((p) => this.pidOf(p.pane_id) === Number(args[3]))
      if (!pane) throw new Error('no such process')
      const runs = this.runs.get(pane.pane_id)
      return runs === 'agent' ? 'claude --permission-mode bypassPermissions' : runs === 'booting' ? `sh ${CLI}/boot-${pane.label}.sh` : '-zsh'
    }
    const [a, b] = args
    const verb = `${a} ${b}`
    if (verb === 'pane list') return reply({ type: 'pane_list', panes: this.panes })
    if (verb === 'pane process-info') {
      const pid = this.pidOf(this.pane(args[3]).pane_id)
      return reply({ process_info: { shell_pid: pid, foreground_process_group_id: pid, foreground_processes: [{ pid, name: 'zsh', argv0: '-zsh', argv: ['-zsh'] }] } })
    }
    if (verb === 'workspace create') return reply({ root_pane: this.make() })
    if (verb === 'tab create') return reply({ root_pane: this.make(), tab: { tab_id: `t${this.made}` } })
    if (verb === 'pane split') return reply({ pane: this.make() })
    if (verb === 'pane rename') {
      this.pane(args[2]).label = args[3]
      return ''
    }
    if (verb === 'pane send-text') {
      this.pane(args[2])
      if (this.eats > 0) this.eats -= 1
      else this.typed.add(args[2])
      return ''
    }
    if (verb === 'pane send-keys') {
      this.pane(args[2])
      if (args[3] === 'enter' && this.typed.delete(args[2])) this.runs.set(args[2], 'booting')
      return ''
    }
    if (verb === 'pane read') return this.typed.has(args[2]) ? `% clear; exec sh ${CLI}/boot-${this.pane(args[2]).label}.sh` : '%'
    if (verb === 'pane report-agent') {
      this.known.add(this.pane(args[2]).pane_id)
      return ''
    }
    if (verb === 'pane release-agent' || verb === 'pane report-metadata' || verb === 'tab close') return ''
    if (verb === 'agent get') {
      if (!this.known.has(args[2])) throw new Error('agent_not_found')
      return reply({ agent: { state: 'idle' } })
    }
    if (verb === 'pane close') {
      this.pane(args[2])
      this.panes = this.panes.filter((p) => p.pane_id !== args[2])
      return ''
    }
    throw new Error(`the fake herdr has no answer for: ${args.join(' ')}`)
  }

  runsIn(label: string): Runs | undefined {
    const pane = this.panes.find((p) => p.label === label)
    return pane ? this.runs.get(pane.pane_id) : undefined
  }
}

/** The runner of a boot that waits: every call goes to the fake. */
const waiting = (herdr: FakeHerdr): CommandRunner => ({
  run: (file, args) => herdr.answer(file, args),
  runQuiet: (file, args) => {
    try {
      herdr.answer(file, args)
    } catch {
      // best effort, as the real one
    }
  },
  probe: (file, args) => {
    if (args[0] === '--version') return true
    try {
      herdr.answer(file, args)
      return true
    } catch {
      return false
    }
  }
})

/** A main thread that forks nothing: only `herdr --version` (asked once, at the app's start) may pass. */
function noForks(): CommandRunner & { forked: string[] } {
  const forked: string[] = []
  const refuse = (_file: string, args: string[]): never => {
    forked.push(args.join(' '))
    throw new Error(`forked on the main thread: ${args.join(' ')}`)
  }
  return { forked, run: refuse, runQuiet: (file, args) => void forked.push(`${file} ${args.join(' ')}`), probe: (file, args) => args[0] === '--version' || refuse(file, args) }
}

let now = 0
beforeEach(() => {
  now = 1_000_000
  vi.spyOn(Date, 'now').mockImplementation(() => now)
  vi.mocked(submitViaHerdr).mockClear()
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

const tick = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))

function beside(herdr: FakeHerdr, over: { runner?: CommandRunner; asyncRunner?: AsyncCliRunner } = {}) {
  const runner = over.runner ?? noForks()
  const mux = new HerdrHostMultiplexer({
    session: 't',
    configPath: '/c',
    runner,
    asyncRunner:
      over.asyncRunner ??
      (async (args) => {
        await tick() // a real child comes back on a later turn of the loop
        return herdr.answer('herdr', args)
      }),
    exec: async (file, args) => herdr.answer(file, args),
    pause: async (ms) => void (now += ms),
    startServer: () => undefined
  })
  return { mux, runner }
}

const worlds: Record<string, () => FakeHerdr> = {
  'an empty server': () => new FakeHerdr(),
  'a server with other cards': () => new FakeHerdr([{ pane_id: 'w1:p1', label: 'cookrew_other', agent: 'claude', workspace_id: 'w1', runs: 'agent' }]),
  'an idle starter pane to take over': () => new FakeHerdr([{ pane_id: 'w1:p1', label: null, workspace_id: 'w1' }]),
  'its own pane with the agent running': () => new FakeHerdr([{ pane_id: 'w1:p1', label: 'cookrew_abc', agent: 'claude', workspace_id: 'w1', runs: 'agent' }]),
  'a husk: its pane, a bare shell': () => new FakeHerdr([{ pane_id: 'w1:p1', label: 'cookrew_abc', workspace_id: 'w1', runs: 'shell' }]),
  'a shell that eats the first boot line': () => {
    const herdr = new FakeHerdr([{ pane_id: 'w1:p1', label: 'cookrew_other', agent: 'claude', workspace_id: 'w1', runs: 'agent' }])
    herdr.eats = 1
    return herdr
  }
}

describe('the same boot, run two ways', () => {
  for (const [name, world] of Object.entries(worlds)) {
    it(`${name}: beside the main thread it runs the same commands in the same order, and forks nothing`, async () => {
      const inline = world()
      const waited = new HerdrHostMultiplexer({ session: 't', configPath: '/c', runner: waiting(inline), sleep: (ms) => void (now += ms), startServer: () => undefined })
      waited.ensureSession(SPEC)
      const spawnInline = waited.attachSpawn(SPEC)

      now = 1_000_000
      const herdr = world()
      const { mux, runner } = beside(herdr)
      const found: boolean[] = []
      const spawn = await mux.prepareAttach(SPEC, { found: (existed) => void found.push(existed) })
      await mux.attachSettled(SPEC.sessionName)

      expect(spawn).toEqual(spawnInline)
      // The one call more is the inventory read for whoever waited for the boot.
      expect(herdr.calls.at(-1)).toBe('herdr pane list')
      expect(herdr.calls.slice(0, -1)).toEqual(inline.calls)
      expect((runner as ReturnType<typeof noForks>).forked).toEqual([])
      expect(found).toEqual([name.startsWith('its own') || name.startsWith('a husk')])
      expect(herdr.runsIn('cookrew_abc')).toBe(inline.runsIn('cookrew_abc'))
      expect(['agent', 'booting']).toContain(herdr.runsIn('cookrew_abc'))
      expect(mux.lastBootAt('cookrew_abc') === null).toBe(name.startsWith('its own'))
    })
  }
})

describe('boots side by side', () => {
  it('pick their panes one at a time: the starter pane goes to one card, the other makes its own', async () => {
    const herdr = worlds['an idle starter pane to take over']()
    const { mux } = beside(herdr)
    await Promise.all([mux.prepareAttach(spec('cookrew_a')), mux.prepareAttach(spec('cookrew_b'))])
    expect(herdr.panes.map((p) => p.label).sort()).toEqual(['cookrew_a', 'cookrew_b'])
    expect(herdr.calls.filter((c) => c.startsWith('herdr pane rename'))).toHaveLength(2)
    expect(herdr.calls.filter((c) => c.startsWith('herdr tab create'))).toHaveLength(1)
    expect([herdr.runsIn('cookrew_a'), herdr.runsIn('cookrew_b')]).toEqual(['booting', 'booting'])
  })

  it('of one session run one after the other: the second finds the first one’s pane and makes none', async () => {
    const herdr = worlds['a server with other cards']()
    const { mux } = beside(herdr)
    const found: boolean[] = []
    await Promise.all([
      mux.prepareAttach(SPEC, { found: (existed) => void found.push(existed) }),
      mux.prepareAttach(SPEC, { found: (existed) => void found.push(existed) })
    ])
    expect(found).toEqual([false, true])
    expect(herdr.calls.filter((c) => c.startsWith('herdr tab create'))).toHaveLength(1)
    expect(herdr.calls.filter((c) => c.includes('send-text'))).toHaveLength(1)
    expect(herdr.panes.filter((p) => p.label === 'cookrew_abc')).toHaveLength(1)
  })
})

/** An async runner that stops at the first call starting with `at` until told to go on. */
function held(herdr: FakeHerdr, at: string) {
  let go: () => void = () => undefined
  let reached: () => void = () => undefined
  const arrived = new Promise<void>((resolve) => (reached = resolve))
  const gate = new Promise<void>((resolve) => (go = resolve))
  let once = false
  const asyncRunner: AsyncCliRunner = async (args) => {
    await tick()
    if (!once && args.join(' ').startsWith(at)) {
      once = true
      const answer = herdr.answer('herdr', args)
      reached()
      await gate
      return answer
    }
    return herdr.answer('herdr', args)
  }
  return { asyncRunner, arrived, go: () => go() }
}

describe('a workspace’s worth of boots', () => {
  it('runs two herdr children at a time, and the cards asked for first come up first', async () => {
    const herdr = new FakeHerdr(
      Array.from({ length: 12 }, (_, i) => ({ pane_id: `w1:p${i + 1}`, label: `cookrew_${i + 1}`, agent: 'claude', workspace_id: 'w1', runs: 'agent' as const }))
    )
    let running = 0
    let most = 0
    const up: string[] = []
    const { mux } = beside(herdr, {
      asyncRunner: async (args) => {
        most = Math.max(most, (running += 1))
        await tick()
        running -= 1
        return herdr.answer('herdr', args)
      }
    })
    await Promise.all(Array.from({ length: 12 }, (_, i) => mux.prepareAttach(spec(`cookrew_${i + 1}`)).then(() => void up.push(`cookrew_${i + 1}`))))
    expect(most).toBe(BOOT_CHILDREN_AT_ONCE)
    expect(up).toEqual(Array.from({ length: 12 }, (_, i) => `cookrew_${i + 1}`))
    expect(herdr.calls.some((c) => c.includes('send-text') || c.includes('tab create'))).toBe(false)
  })
})

describe('a session ended while it boots', () => {
  it('stops before the next step, and its pane, labelled or not yet, is closed', async () => {
    for (const at of ['tab create', 'pane send-text']) {
      const herdr = worlds['a server with other cards']()
      const stop = held(herdr, at)
      const { mux } = beside(herdr, { runner: waiting(herdr), asyncRunner: stop.asyncRunner })
      const boot = mux.prepareAttach(SPEC)
      const outcome = boot.then(
        () => 'booted',
        (error: unknown) => error
      )
      await stop.arrived
      const before = herdr.calls.length
      mux.killSession(SPEC.sessionName)
      stop.go()
      expect(await outcome, at).toBeInstanceOf(StepsStopped)
      await mux.attachSettled(SPEC.sessionName)
      expect(herdr.panes.map((p) => p.label), at).toEqual(['cookrew_other'])
      const after = herdr.calls.slice(before)
      expect(after.some((c) => c.includes('send-keys') || c.includes('send-text') || c.includes('report-agent')), at).toBe(false)
      expect(after.filter((c) => c.startsWith('herdr pane close')).length, at).toBeGreaterThan(0)
    }
  })

  it('leaves a pane that was there before the boot to whoever ended the session', async () => {
    const herdr = worlds['a husk: its pane, a bare shell']()
    const stop = held(herdr, 'pane send-text')
    const { mux } = beside(herdr, { asyncRunner: stop.asyncRunner })
    const outcome = mux.prepareAttach(SPEC).catch((error: unknown) => error)
    await stop.arrived
    mux.closeSessionSoon('cookrew_none') // another session's end stops nothing here
    stop.go()
    expect(await outcome).toMatchObject({ file: 'herdr' })
    expect(herdr.calls.filter((c) => c.startsWith('herdr pane close'))).toEqual([])
  })
})

describe('a herdr that stops answering', () => {
  it('ends the boot as silent, and is never read as "no panes": nothing is created', async () => {
    vi.useFakeTimers()
    const herdr = worlds['its own pane with the agent running']()
    // It answers that it is up, then never again: the listing is the call whose
    // failure the steps would take for an empty server.
    let asked = 0
    const never: AsyncCliRunner = (args) => {
      asked += 1
      if (asked === 1) return Promise.resolve(herdr.answer('herdr', args))
      herdr.calls.push(`herdr ${args.join(' ')}`)
      return new Promise(() => undefined)
    }
    const { mux } = beside(herdr, { asyncRunner: never })
    const outcome = mux.prepareAttach(SPEC).catch((error: unknown) => error)
    await vi.advanceTimersByTimeAsync(BOOT_STEP_MS + 1)
    expect(await outcome).toBeInstanceOf(HerdrSilent)
    expect(herdr.calls).toEqual(['herdr pane list', 'herdr pane list'])
  })
})

describe('herdr’s own prompt', () => {
  it('waits for a boot in flight, then goes to the pane the boot made', async () => {
    const herdr = worlds['a server with other cards']()
    const stop = held(herdr, 'pane send-text')
    const { mux } = beside(herdr, { asyncRunner: stop.asyncRunner })
    const boot = mux.prepareAttach(SPEC)
    await stop.arrived
    const sent = mux.submitAgent(SPEC.sessionName, 'hello', 5_000)
    await tick()
    await tick()
    expect(submitViaHerdr).not.toHaveBeenCalled()
    stop.go()
    await boot
    expect(await sent).toBe('submitted')
    const made = herdr.panes.find((p) => p.label === SPEC.sessionName)?.pane_id
    expect(vi.mocked(submitViaHerdr).mock.calls[0][0]).toMatchObject({ target: made, prompt: 'hello' })
    // The boot line went in before the prompt did.
    expect(herdr.runsIn(SPEC.sessionName)).toBe('booting')
  })
})
