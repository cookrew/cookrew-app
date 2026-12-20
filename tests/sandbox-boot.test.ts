import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { catalogModel, CONNECT_FOR_MS, hostModelFor, fsBootDir, runSandboxBoot, workspaceNameFor, type ConnectResult, type JoinAnswer, type SandboxBootDeps } from '../src/main/sandbox-boot'
import type { LiveValues } from '../src/shared/launch-settings'
import type { SandboxBootFile, SandboxBootState } from '../src/shared/sandbox'

/**
 * THE COOKREW INSIDE A SANDBOX SETS ITSELF UP (main/sandbox-boot.ts): join,
 * Magpie on, the host's Magpie, the model, the workspace, the agent, with
 * state.json after every step, and nothing new after `ready`.
 */

const BOOT: SandboxBootFile = {
  name: 'Sandbox 2',
  host: { deviceId: 'host-device-1', name: 'Solis-Core' },
  workspace: { name: 'Sandbox 2', dir: '/home/user/work/main' },
  model: 'claude/claude-haiku-5-5',
  agent: { preset: 'Claude Code', name: 'Claude', firstTask: 'Say hello' }
}

interface World {
  deps: SandboxBootDeps
  states: SandboxBootState[]
  calls: string[]
  code: { value: string | null }
  clock: { at: number }
}

function world(options: { boot?: unknown; signedIn?: boolean; join?: JoinAnswer; connect?: (n: number) => ConnectResult; models?: readonly string[]; live?: LiveValues; workspaces?: { id: string; name: string }[]; cards?: { id: string; name: string }[]; prior?: SandboxBootState } = {}): World {
  const states: SandboxBootState[] = options.prior ? [options.prior] : []
  const calls: string[] = []
  const code = { value: 'JOIN-CODE-1' as string | null }
  const clock = { at: 1_000 }
  let device: string | null = options.signedIn ? 'dev-sandbox' : null
  let live: LiveValues = options.live ?? { magpie: false, magpieRemote: false }
  let asks = 0
  const deps: SandboxBootDeps = {
    files: {
      readBoot: () => (options.boot === undefined ? BOOT : options.boot),
      readCode: () => code.value,
      dropCode: () => {
        calls.push('drop code')
        code.value = null
      },
      readState: () => states[states.length - 1] ?? null,
      writeState: (state) => void states.push(state),
      mkdirp: (dir) => void calls.push(`mkdir ${dir}`)
    },
    deviceId: () => device,
    join: async (input) => {
      calls.push(`join ${input.name}`)
      const answer = options.join ?? { ok: true }
      if (answer.ok) device = 'dev-sandbox'
      return answer
    },
    live: () => live,
    setLive: (values) => {
      calls.push(`live ${values.magpie} ${values.magpieRemote}`)
      live = values
      return true
    },
    connect: async (peer, name) => {
      asks += 1
      calls.push(`connect ${peer} ${name}`)
      return options.connect ? options.connect(asks) : { ok: true, providerId: 'solis-core' }
    },
    models: async () => options.models ?? ['solis-core/claude/claude-haiku-5-5'],
    setDefaultModel: (model) => void calls.push(`model ${model}`),
    workspaces: () => options.workspaces ?? [],
    createWorkspace: (name, dir) => {
      calls.push(`workspace ${name} ${dir}`)
      return { id: 'ws-new' }
    },
    focus: (id) => void calls.push(`focus ${id}`),
    cards: () => options.cards ?? [],
    createCard: (input) => {
      calls.push(`card ${input.preset} ${input.name} ${input.cwd} ${input.prompt ?? '-'}`)
      return { id: 'card-1' }
    },
    sleep: async (ms) => {
      clock.at += ms
    },
    now: () => clock.at
  }
  return { deps, states, calls, code, clock }
}

describe('runSandboxBoot', () => {
  it('joins, switches Magpie on, uses the host’s Magpie and model, makes the workspace and the agent, saying each step', async () => {
    const w = world()
    expect(await runSandboxBoot(w.deps)).toEqual({ step: 'ready' })
    expect(w.calls).toEqual([
      'join Sandbox 2',
      'drop code',
      'live true true',
      'connect host-device-1 Solis-Core',
      'model solis-core/claude/claude-haiku-5-5',
      'mkdir /home/user/work/main',
      'workspace Sandbox 2 /home/user/work/main',
      'card Claude Code Claude /home/user/work/main Say hello'
    ])
    expect(w.states.map((s) => s.step)).toEqual(['joined', 'magpie', 'workspace', 'agent', 'ready'])
    expect(w.states[w.states.length - 1]).toEqual({ step: 'ready', deviceId: 'dev-sandbox', workspaceId: 'ws-new', cardId: 'card-1', at: 1_000 })
  })

  // Owner 2026-12-02: a new cloud sandbox came up with TWO workspaces — the
  // empty "My Workspace" store.ts seeds at first launch, and the boot's own.
  // The boot takes the seed over instead; nothing is made and then deleted.
  it('takes the empty seed workspace over and puts the agent in it', async () => {
    const w = world({ workspaces: [{ id: 'ws-seed', name: 'My Workspace' }] })
    w.deps.adoptSeed = (id, name, dir) => {
      w.calls.push(`adopt ${id} ${name} ${dir}`)
      return true
    }
    expect(await runSandboxBoot(w.deps)).toEqual({ step: 'ready' })
    expect(w.calls.filter((c) => !c.startsWith('join') && !c.startsWith('live') && !c.startsWith('connect') && !c.startsWith('model') && c !== 'drop code')).toEqual([
      'mkdir /home/user/work/main',
      'adopt ws-seed Sandbox 2 /home/user/work/main',
      'focus ws-seed',
      'card Claude Code Claude /home/user/work/main Say hello'
    ])
    expect(w.states[w.states.length - 1]).toMatchObject({ step: 'ready', workspaceId: 'ws-seed' })
  })

  // Owner 2026-12-18: still two workspaces, prompt or none — the seed already held
  // Conductor, TODO and the pinned apps, so it was never "empty". One workspace,
  // named after the user: "anvztor's workspace".
  it('takes the seed over under the user’s name, whatever this app put on it', async () => {
    const w = world({ workspaces: [{ id: 'ws-seed', name: 'My Workspace' }] })
    w.deps.username = () => 'anvztor'
    w.deps.adoptSeed = (id, name, dir) => (w.calls.push(`adopt ${id} ${name} ${dir}`), true)
    expect(await runSandboxBoot(w.deps)).toEqual({ step: 'ready' })
    expect(w.calls).toContain("adopt ws-seed anvztor's workspace /home/user/work/main")
    expect(w.calls.some((c) => c.startsWith('workspace '))).toBe(false)
    expect(w.states[w.states.length - 1]).toMatchObject({ step: 'ready', workspaceId: 'ws-seed' })
  })

  it('a workspace it made itself is named after the user too', async () => {
    const w = world({ workspaces: [{ id: 'a', name: 'My Workspace' }, { id: 'b', name: 'Notes' }] })
    w.deps.username = () => 'anvztor'
    expect(await runSandboxBoot(w.deps)).toEqual({ step: 'ready' })
    expect(w.calls).toContain("workspace anvztor's workspace /home/user/work/main")
  })

  it('names: the user’s, else the boot file’s', () => {
    expect(workspaceNameFor(BOOT, 'anvztor')).toBe("anvztor's workspace")
    expect(workspaceNameFor(BOOT, '  ')).toBe('Sandbox 2')
    expect(workspaceNameFor(BOOT, null)).toBe('Sandbox 2')
  })

  it('makes its own when the lone workspace has something on it', async () => {
    const w = world({ workspaces: [{ id: 'ws-used', name: 'My Workspace' }] })
    w.deps.adoptSeed = () => false
    expect(await runSandboxBoot(w.deps)).toEqual({ step: 'ready' })
    expect(w.calls).toContain('workspace Sandbox 2 /home/user/work/main')
    expect(w.states[w.states.length - 1]).toMatchObject({ workspaceId: 'ws-new' })
  })

  it('takes nothing over when there is more than one workspace', async () => {
    const w = world({ workspaces: [{ id: 'a', name: 'My Workspace' }, { id: 'b', name: 'Notes' }] })
    const asked: string[] = []
    w.deps.adoptSeed = (id) => (asked.push(id), true)
    expect(await runSandboxBoot(w.deps)).toEqual({ step: 'ready' })
    expect(asked).toEqual([])
    expect(w.calls).toContain('workspace Sandbox 2 /home/user/work/main')
  })

  it('a restart after ready does nothing new', async () => {
    const w = world({ signedIn: true, prior: { step: 'ready', deviceId: 'dev-sandbox', at: 1 } })
    expect(await runSandboxBoot(w.deps)).toEqual({ step: 'ready' })
    expect(w.calls).toEqual([])
    expect(w.states).toHaveLength(1)
  })

  it('a restart midway takes each step again without making a second of anything', async () => {
    const w = world({
      signedIn: true,
      live: { magpie: true, magpieRemote: true },
      prior: { step: 'workspace', deviceId: 'dev-sandbox', workspaceId: 'ws-1', at: 1 },
      workspaces: [{ id: 'ws-1', name: 'Sandbox 2' }],
      cards: [{ id: 'card-7', name: 'Claude' }]
    })
    expect(await runSandboxBoot(w.deps)).toEqual({ step: 'ready' })
    expect(w.calls).toEqual(['drop code', 'connect host-device-1 Solis-Core', 'model solis-core/claude/claude-haiku-5-5', 'mkdir /home/user/work/main', 'focus ws-1'])
    expect(w.states[w.states.length - 1]).toMatchObject({ step: 'ready', workspaceId: 'ws-1', cardId: 'card-7' })
  })

  // 12-20: a saved card starts only when viewed; a sandbox has no viewer, so its Conductor never ran.
  it('starts every agent on the workspace, the Conductor with the boot agent', async () => {
    const w = world({
      signedIn: true,
      live: { magpie: true, magpieRemote: true },
      workspaces: [{ id: 'ws-1', name: 'Sandbox 2' }],
      cards: [{ id: 'conductor', name: 'Conductor' }, { id: 'card-7', name: 'Claude' }]
    })
    const woke: string[] = []
    w.deps.wake = (id) => void woke.push(id)
    expect(await runSandboxBoot(w.deps)).toEqual({ step: 'ready' })
    expect(woke).toEqual(['conductor', 'card-7'])
  })

  it('a refused join is a sentence in state.json, and the code is gone all the same', async () => {
    const w = world({ join: { ok: false, why: 'That code was already used.' } })
    const outcome = await runSandboxBoot(w.deps)
    expect(outcome).toEqual({ step: 'failed', error: 'The sandbox could not join your account: That code was already used.' })
    expect(w.code.value).toBeNull()
    expect(w.states).toEqual([{ step: 'failed', error: 'The sandbox could not join your account: That code was already used.', at: 1_000 }])
    expect(JSON.stringify(w.states)).not.toContain('JOIN-CODE-1')
    expect(w.calls).not.toContain('connect host-device-1 Solis-Core')
  })

  it('the code goes when the join throws too', async () => {
    const w = world()
    w.deps.join = async () => {
      throw new Error('socket hang up')
    }
    expect((await runSandboxBoot(w.deps)).step).toBe('failed')
    expect(w.code.value).toBeNull()
  })

  it('signed out with no code left says what to do', async () => {
    const w = world()
    w.code.value = null
    expect(await runSandboxBoot(w.deps)).toMatchObject({ step: 'failed', error: expect.stringMatching(/no join code/) })
  })

  it('asks the host’s Magpie again with growing waits until it answers', async () => {
    const w = world({ connect: (n) => (n < 4 ? { ok: false, why: 'The other computer did not answer.' } : { ok: true, providerId: 'solis-core' }) })
    expect(await runSandboxBoot(w.deps)).toEqual({ step: 'ready' })
    expect(w.calls.filter((c) => c.startsWith('connect'))).toHaveLength(4)
    expect(w.clock.at).toBe(1_000 + 2_000 + 4_000 + 8_000)
  })

  it('gives up on the host’s Magpie after about two minutes, with its last words', async () => {
    const w = world({ connect: () => ({ ok: false, why: 'The other computer did not answer.' }) })
    const outcome = await runSandboxBoot(w.deps)
    expect(outcome).toEqual({ step: 'failed', error: 'Could not use Solis-Core’s Magpie: The other computer did not answer.' })
    expect(w.clock.at - 1_000).toBeLessThanOrEqual(CONNECT_FOR_MS)
    expect(w.clock.at - 1_000).toBeGreaterThan(CONNECT_FOR_MS / 2)
    expect(w.states.map((s) => s.step)).toEqual(['joined', 'failed'])
    expect(w.states[1]).toMatchObject({ deviceId: 'dev-sandbox' })
  })

  it('a model the catalog never shows leaves the default alone and the boot goes on', async () => {
    const w = world({ models: ['solis-core/claude/claude-opus-5-5'] })
    expect(await runSandboxBoot(w.deps)).toEqual({ step: 'ready' })
    expect(w.calls.some((c) => c.startsWith('model'))).toBe(false)
  })

  // Found on Solis 2026-11-29: a host with no route default named no model, and the card booted unrouted ("Not logged in").
  it('no model named: picks one of the host’s own for the agent, before the card is made', async () => {
    const { model: _none, ...unnamed } = BOOT
    const w = world({ boot: unnamed, models: ['other/claude/claude-sonnet-5-5', 'solis-core/claude/claude-haiku-5-5', 'solis-core/claude/claude-sonnet-5-5', 'solis-core/claude/claude-opus-5-5'] })
    expect(await runSandboxBoot(w.deps)).toEqual({ step: 'ready' })
    const model = w.calls.findIndex((c) => c === 'model solis-core/claude/claude-sonnet-5-5')
    expect(model).toBeGreaterThanOrEqual(0)
    expect(model).toBeLessThan(w.calls.findIndex((c) => c.startsWith('card')))
  })

  it('no agent asked: no card, and ready after the workspace', async () => {
    const { agent: _agent, model: _model, ...bare } = BOOT
    const w = world({ boot: bare })
    expect(await runSandboxBoot(w.deps)).toEqual({ step: 'ready' })
    expect(w.calls.some((c) => c.startsWith('card') || c.startsWith('model'))).toBe(false)
    expect(w.states.map((s) => s.step)).toEqual(['joined', 'magpie', 'workspace', 'ready'])
  })

  it('an unreadable boot file fails at once, and the code goes', async () => {
    const w = world({ boot: { name: 'x' } })
    expect(await runSandboxBoot(w.deps)).toMatchObject({ step: 'failed' })
    expect(w.code.value).toBeNull()
    expect(w.calls).toEqual(['drop code'])
  })

  it('a step that throws is a failure with its sentence, not a crash', async () => {
    const w = world()
    w.deps.createWorkspace = () => {
      throw new Error('That folder cannot be read.')
    }
    expect(await runSandboxBoot(w.deps)).toEqual({ step: 'failed', error: 'The sandbox could not finish setting up: That folder cannot be read.' })
  })
})

describe('hostModelFor', () => {
  it('takes the host’s Sonnet, else its Haiku, else its first Claude, for a Claude card; nothing from another provider', () => {
    expect(hostModelFor('Claude Code', 'p', ['p/claude/claude-opus-5-5', 'p/claude/claude-sonnet-5-5', 'p/claude/claude-haiku-5-5'])).toBe('p/claude/claude-sonnet-5-5')
    expect(hostModelFor('Claude Code', 'p', ['p/claude/claude-opus-5-5', 'p/claude/claude-haiku-5-5'])).toBe('p/claude/claude-haiku-5-5')
    expect(hostModelFor('Claude Code', 'p', ['p/claude/claude-opus-5-5', 'p/gpt/x'])).toBe('p/claude/claude-opus-5-5')
    expect(hostModelFor('Claude Code', 'p', ['q/claude/claude-sonnet-5-5'])).toBeNull()
    expect(hostModelFor('Claude Code', 'p', [])).toBeNull()
  })
})

describe('catalogModel', () => {
  it('takes the model as named, or behind the host’s provider id', () => {
    expect(catalogModel('a/b', 'p', ['a/b'])).toBe('a/b')
    expect(catalogModel('claude/x', 'solis-core', ['solis-core/claude/x'])).toBe('solis-core/claude/x')
    expect(catalogModel('claude/x', 'solis-core', ['other/claude/x'])).toBeNull()
  })
})

describe('fsBootDir', () => {
  let dir: string | null = null
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true })
    dir = null
  })

  it('reads the boot file and the code, deletes the code, and writes state.json whole and private', () => {
    dir = mkdtempSync(path.join(tmpdir(), 'cookrew-boot-'))
    writeFileSync(path.join(dir, 'boot.json'), JSON.stringify(BOOT))
    writeFileSync(path.join(dir, 'join-code'), 'ABC-123\n', { mode: 0o600 })
    const files = fsBootDir(dir)
    expect(files.readBoot()).toEqual(BOOT)
    expect(files.readCode()).toBe('ABC-123')
    files.dropCode()
    expect(existsSync(path.join(dir, 'join-code'))).toBe(false)
    expect(files.readCode()).toBeNull()
    expect(files.readState()).toBeNull()
    files.writeState({ step: 'joined', deviceId: 'd1', at: 7 })
    expect(JSON.parse(readFileSync(path.join(dir, 'state.json'), 'utf8'))).toEqual({ step: 'joined', deviceId: 'd1', at: 7 })
    // POSIX modes: Windows has none to read (its files say 0o666).
    if (process.platform !== 'win32') expect(statSync(path.join(dir, 'state.json')).mode & 0o777).toBe(0o600)
    expect(existsSync(path.join(dir, 'state.json.tmp'))).toBe(false)
    expect(files.readState()).toEqual({ step: 'joined', deviceId: 'd1', at: 7 })
  })
})

// Taking the seed over (index.ts adoptSeed → sandbox-seed.ts), on a real store:
// the seed ends with the boot's name and the boot's folder as its primary.
describe('taking the seed over, on the store', () => {
  const onStore = async (live: boolean, running = false) => {
    const { WorkspaceStore } = await import('../src/main/store')
    const { takeSeedOver } = await import('../src/main/sandbox-seed')
    const { DEFAULT_TERMINAL_SIZE } = await import('../src/shared/model')
    const { mkdirSync } = await import('node:fs')
    const base = mkdtempSync(path.join(tmpdir(), 'cookrew-seed-'))
    const work = path.join(base, 'work', 'main')
    mkdirSync(work, { recursive: true })
    const store = new WorkspaceStore(path.join(base, 'data'))
    const seed = store.list().workspaces
    expect(seed).toHaveLength(1)
    const id = seed[0].id
    const old = seed[0].dir
    // The Conductor this app starts on the seed, in its folder, before the boot runs.
    if (live) store.addNode({ kind: 'terminal', id: 'conductor', name: 'Conductor', preset: 'Shell', command: '', cwd: old, orch: true, role: null, position: { x: 0, y: 0 }, size: DEFAULT_TERMINAL_SIZE }, id)
    const moves = {
      store,
      addDir: (w: string, d: string) => store.addWorkspaceDir(w, d),
      setPrimary: (w: string, d: string) => store.setPrimaryDir(w, d),
      removeDir: (w: string, d: string) => store.removeWorkspaceDir(w, d),
      moveCard: (cardId: string, to: string) => {
        if (running) return false
        store.updateNodeUnsafe(cardId, { cwd: to })
        return true
      }
    }
    const taken = takeSeedOver(moves, id, "anvztor's workspace", work)
    const after = store.list().workspaces
    const conductor = store.workspaceState(id).nodes.find((n) => n.id === 'conductor')
    rmSync(base, { recursive: true, force: true })
    return { taken, id, old, work, after, conductorCwd: conductor?.kind === 'terminal' ? conductor.cwd : null }
  }

  it('renames it and makes the boot folder its one directory', async () => {
    const { taken, id, work, after } = await onStore(false)
    expect(taken).toBe(true)
    expect(after).toHaveLength(1)
    expect(after[0]).toMatchObject({ id, name: "anvztor's workspace", dir: work, dirs: [work] })
  })

  // 12-20: left in the home folder, the Conductor was refused (untrusted folder) and @Conductor went unanswered.
  it('moves the Conductor into the boot folder, which is then its one folder', async () => {
    const { taken, id, work, after, conductorCwd } = await onStore(true)
    expect(taken).toBe(true)
    expect(after[0]).toMatchObject({ id, name: "anvztor's workspace", dir: work, dirs: [work] })
    expect(conductorCwd).toBe(work)
  })

  // 0.8.133–0.8.151: every new sandbox failed "Cannot remove a directory a live terminal is using".
  it('keeps a folder a running terminal uses, and does not fail', async () => {
    const { taken, id, old, work, after } = await onStore(true, true)
    expect(taken).toBe(true)
    expect(after).toHaveLength(1)
    expect(after[0]).toMatchObject({ id, name: "anvztor's workspace", dir: work, dirs: [work, old] })
  })
})
