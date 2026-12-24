import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { catalogModel, CONNECT_FOR_MS, hostModelFor, fsBootDir, runSandboxBoot, sandboxSeedOf, workspaceNameFor, type ConnectResult, type JoinAnswer, type SandboxBootDeps } from '../src/main/sandbox-boot'
import type { LiveValues } from '../src/shared/launch-settings'
import { SANDBOX_WORKSPACE_DIR, type SandboxBootFile, type SandboxBootState } from '../src/shared/sandbox'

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
  /** `orch` of every card made. */
  orch: boolean[]
  code: { value: string | null }
  clock: { at: number }
}

function world(options: { boot?: unknown; signedIn?: boolean; join?: JoinAnswer; connect?: (n: number) => ConnectResult; models?: readonly string[]; live?: LiveValues; workspaces?: { id: string; name: string }[]; cards?: { id: string; name: string }[]; prior?: SandboxBootState } = {}): World {
  const states: SandboxBootState[] = options.prior ? [options.prior] : []
  const calls: string[] = []
  const orch: boolean[] = []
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
      orch.push(input.orch === true)
      return { id: 'card-1' }
    },
    sleep: async (ms) => {
      clock.at += ms
    },
    now: () => clock.at
  }
  return { deps, states, calls, orch, code, clock }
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
    expect(w.states[w.states.length - 1]).toEqual({
      step: 'ready',
      deviceId: 'dev-sandbox',
      workspaceId: 'ws-new',
      cardId: 'card-1',
      at: 1_000,
      took: { join: 0, models: 0, workspace: 0, agent: 0 }
    })
  })

  // Owner 2026-12-02/12-18/12-20: ONE workspace, born right. The store seeded
  // it with the boot's name and folder (sandboxSeedOf) before the boot ran;
  // the boot finds it and gives it the account's name. Nothing is taken over,
  // no folder is added or removed, and no second workspace is made.
  it('finds the seed the store made from the boot file, and names it after the user', async () => {
    const w = world({ workspaces: [{ id: 'ws-seed', name: 'Sandbox 2' }] })
    w.deps.username = () => 'anvztor'
    w.deps.renameWorkspace = (id, name) => void w.calls.push(`rename ${id} ${name}`)
    expect(await runSandboxBoot(w.deps)).toEqual({ step: 'ready' })
    expect(w.calls.filter((c) => !c.startsWith('join') && !c.startsWith('live') && !c.startsWith('connect') && !c.startsWith('model') && c !== 'drop code')).toEqual([
      'mkdir /home/user/work/main',
      "rename ws-seed anvztor's workspace",
      'focus ws-seed',
      'card Claude Code Claude /home/user/work/main Say hello'
    ])
    expect(w.orch).toEqual([true])
    expect(w.states[w.states.length - 1]).toMatchObject({ step: 'ready', workspaceId: 'ws-seed' })
  })

  it('a seed already under the user’s name is not renamed again', async () => {
    const w = world({ workspaces: [{ id: 'ws-seed', name: "anvztor's workspace" }] })
    w.deps.username = () => 'anvztor'
    w.deps.renameWorkspace = (id, name) => void w.calls.push(`rename ${id} ${name}`)
    expect(await runSandboxBoot(w.deps)).toEqual({ step: 'ready' })
    expect(w.calls.some((c) => c.startsWith('rename') || c.startsWith('workspace '))).toBe(false)
  })

  it('the seed: the boot’s name and folder; an unreadable boot file still never seeds the home folder', () => {
    expect(sandboxSeedOf({ readBoot: () => BOOT })).toEqual({ name: 'Sandbox 2', dir: '/home/user/work/main' })
    expect(sandboxSeedOf({ readBoot: () => null })).toEqual({ name: 'Workspace', dir: SANDBOX_WORKSPACE_DIR })
    expect(sandboxSeedOf({ readBoot: () => ({ ...BOOT, workspace: { name: 'x', dir: 'relative/dir' } }) })).toEqual({ name: 'Workspace', dir: SANDBOX_WORKSPACE_DIR })
    expect(SANDBOX_WORKSPACE_DIR).not.toBe('/home/user')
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

  it('makes its own when no workspace is the boot’s', async () => {
    const w = world({ workspaces: [{ id: 'ws-other', name: 'My Workspace' }] })
    expect(await runSandboxBoot(w.deps)).toEqual({ step: 'ready' })
    expect(w.calls).toContain('workspace Sandbox 2 /home/user/work/main')
    expect(w.states[w.states.length - 1]).toMatchObject({ workspaceId: 'ws-new' })
  })

  // Owner 2026-12-20: no second agent when the boot names none: the desktop's default orch, in the workspace folder.
  it('no agent named: the default agent, leading, in the workspace folder', async () => {
    const { agent: _agent, ...bare } = BOOT
    const w = world({ boot: bare, workspaces: [{ id: 'ws-seed', name: 'Sandbox 2' }] })
    w.deps.defaultAgent = () => ({ preset: 'Claude', name: 'Conductor' })
    expect(await runSandboxBoot(w.deps)).toEqual({ step: 'ready' })
    expect(w.calls.filter((c) => c.startsWith('card'))).toEqual(['card Claude Conductor /home/user/work/main -'])
    expect(w.orch).toEqual([true])
    expect(w.states.map((s) => s.step)).toEqual(['joined', 'magpie', 'workspace', 'agent', 'ready'])
  })

  it('no agent named and a card there already: that one is kept, none is added', async () => {
    const { agent: _agent, ...bare } = BOOT
    const w = world({ boot: bare, workspaces: [{ id: 'ws-seed', name: 'Sandbox 2' }], cards: [{ id: 'card-9', name: 'Helper' }] })
    w.deps.defaultAgent = () => ({ preset: 'Claude', name: 'Conductor' })
    expect(await runSandboxBoot(w.deps)).toEqual({ step: 'ready' })
    expect(w.calls.some((c) => c.startsWith('card'))).toBe(false)
    expect(w.states[w.states.length - 1]).toMatchObject({ cardId: 'card-9' })
  })

  it('a restart after ready does nothing new', async () => {
    const w = world({ signedIn: true, prior: { step: 'ready', deviceId: 'dev-sandbox', at: 1 } })
    expect(await runSandboxBoot(w.deps)).toEqual({ step: 'ready' })
    expect(w.calls).toEqual([])
    expect(w.states).toHaveLength(1)
  })

  // Walked 2026-12-20: the app was restarted inside a ready sandbox, and every agent stayed offline.
  it('a restart after ready starts the workspace’s agents again', async () => {
    const w = world({
      signedIn: true,
      prior: { step: 'ready', deviceId: 'dev-sandbox', workspaceId: 'ws-1', cardId: 'conductor', at: 1 },
      cards: [{ id: 'conductor', name: 'Conductor' }, { id: 'card-7', name: 'Game Agents' }]
    })
    const woke: string[] = []
    w.deps.wake = (id) => void woke.push(id)
    expect(await runSandboxBoot(w.deps)).toEqual({ step: 'ready' })
    expect(woke).toEqual(['conductor', 'card-7'])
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

  it('no agent asked and no default given: no card, and ready after the workspace', async () => {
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

// A NEW SANDBOX, END TO END ON A REAL STORE (owner 2026-12-20): the store is
// seeded from the boot directory the template wrote (index.ts · sandboxSeedOf),
// the boot runs on it, and the sandbox ends with one workspace, one folder and
// one agent in that folder, which Claude trusts without asking. Run again,
// whole or midway, nothing more is made.
describe('a new sandbox, on the store', () => {
  let base: string | null = null
  afterEach(() => {
    if (base) rmSync(base, { recursive: true, force: true })
    base = null
  })

  const sandbox = async (bootFor: (home: string) => SandboxBootFile, options: { defaultAgent?: boolean } = {}) => {
    const { WorkspaceStore } = await import('../src/main/store')
    const { ClaudeCardPrep } = await import('../src/main/claude-card-prep')
    const { DEFAULT_TERMINAL_SIZE } = await import('../src/shared/model')
    const { mkdirSync } = await import('node:fs')
    base = mkdtempSync(path.join(tmpdir(), 'cookrew-sandbox-'))
    const home = path.join(base, 'home')
    const bootDir = path.join(home, '.cookrew-boot')
    mkdirSync(bootDir, { recursive: true })
    // Claude has run in this home: its config is there to say what is trusted.
    writeFileSync(path.join(home, '.claude.json'), '{}\n')
    writeFileSync(path.join(bootDir, 'boot.json'), JSON.stringify(bootFor(home)))
    writeFileSync(path.join(bootDir, 'join-code'), 'JOIN-CODE-1\n')
    const files = fsBootDir(bootDir)
    const store = new WorkspaceStore(path.join(base, 'data'), { seed: sandboxSeedOf(files) })
    let made = 0
    const deps: SandboxBootDeps = {
      files,
      deviceId: () => 'dev-sandbox',
      username: () => 'anvztor',
      join: async () => ({ ok: true }),
      live: () => ({ magpie: true, magpieRemote: true }),
      setLive: () => true,
      connect: async () => ({ ok: true, providerId: 'solis-core' }),
      models: async () => ['solis-core/claude/claude-haiku-5-5'],
      setDefaultModel: () => undefined,
      workspaces: () => store.list().workspaces.map((w) => ({ id: w.id, name: w.name })),
      createWorkspace: () => {
        throw new Error('a second workspace was made')
      },
      focus: (id) => void store.switchWorkspace(id),
      renameWorkspace: (id, name) => store.renameWorkspace(id, name),
      cards: (id) => store.workspaceState(id).nodes.flatMap((node) => (node.kind === 'terminal' ? [{ id: node.id, name: node.name }] : [])),
      createCard: (card) => {
        made += 1
        const id = `card-${made}`
        store.addNode({ kind: 'terminal', id, name: card.name, preset: card.preset, command: '', cwd: card.cwd, orch: card.orch === true, role: null, position: { x: 0, y: 0 }, size: DEFAULT_TERMINAL_SIZE }, store.focusedId)
        return { id }
      },
      ...(options.defaultAgent ? { defaultAgent: () => ({ preset: 'Claude', name: 'Conductor' }) } : {}),
      sleep: async () => undefined,
      now: () => 1_000
    }
    const prep = new ClaudeCardPrep({ home, env: {}, exists: () => false })
    const look = () => {
      const workspaces = store.list().workspaces
      const terminals = workspaces.flatMap((w) => store.workspaceState(w.id).nodes.filter((node) => node.kind === 'terminal'))
      return { workspaces, terminals }
    }
    return { store, deps, home, bootDir, prep, look }
  }

  // The boot's folder sits under the sandbox's home, as /home/user/work/main does.
  const inHome = (home: string): SandboxBootFile => ({ ...BOOT, workspace: { name: 'Sandbox 2', dir: path.join(home, 'work', 'main') } })

  // A sandbox is Linux: its boot file names absolute POSIX folders, and a Windows temp folder is none.
  const onSandbox = it.skipIf(process.platform === 'win32')

  onSandbox('the boot’s agent: one workspace, one folder, one card in it, trusted, leading', async () => {
    const s = await sandbox(inHome)
    const work = path.join(s.home, 'work', 'main')
    const before = s.look()
    expect(before.workspaces).toHaveLength(1)
    expect(before.workspaces[0]).toMatchObject({ name: 'Sandbox 2', dir: work, dirs: [work] })
    expect(before.terminals).toHaveLength(0)

    expect(await runSandboxBoot(s.deps)).toEqual({ step: 'ready' })
    const after = s.look()
    expect(after.workspaces).toHaveLength(1)
    expect(after.workspaces[0]).toMatchObject({ name: "anvztor's workspace", dir: work, dirs: [work] })
    expect(after.terminals).toHaveLength(1)
    expect(after.terminals[0]).toMatchObject({ name: 'Claude', cwd: work, orch: true })
    // No "Trust this folder": the card's folder is the workspace's, which is not home.
    expect(s.prep.folderBlock(work, after.workspaces[0].dirs, 'Claude')).toBeNull()
    // The rule is unchanged: home is still never trusted unasked.
    expect(s.prep.folderBlock(s.home, [s.home], 'Conductor')).not.toBeNull()

    // A restart after ready, and one midway (state.json gone): nothing more.
    expect(await runSandboxBoot(s.deps)).toEqual({ step: 'ready' })
    rmSync(path.join(s.bootDir, 'state.json'))
    expect(await runSandboxBoot(s.deps)).toEqual({ step: 'ready' })
    const again = s.look()
    expect(again.workspaces).toHaveLength(1)
    expect(again.workspaces[0].dirs).toEqual([work])
    expect(again.terminals.map((t) => t.id)).toEqual(after.terminals.map((t) => t.id))
  })

  onSandbox('no agent named: one default agent, in the workspace folder, not home', async () => {
    const s = await sandbox((home) => {
      const { agent: _agent, ...bare } = inHome(home)
      return bare
    }, { defaultAgent: true })
    const work = path.join(s.home, 'work', 'main')
    expect(await runSandboxBoot(s.deps)).toEqual({ step: 'ready' })
    rmSync(path.join(s.bootDir, 'state.json'))
    expect(await runSandboxBoot(s.deps)).toEqual({ step: 'ready' })
    const after = s.look()
    expect(after.workspaces).toHaveLength(1)
    expect(after.workspaces[0].dirs).toEqual([work])
    expect(after.terminals).toHaveLength(1)
    expect(after.terminals[0]).toMatchObject({ name: 'Conductor', cwd: work, orch: true })
    expect(s.prep.folderBlock(work, after.workspaces[0].dirs, 'Conductor')).toBeNull()
  })

  // Off a sandbox nothing changes: the desktop's first run is "My Workspace" in the home folder.
  it('a desktop first run seeds exactly as before', async () => {
    const { WorkspaceStore } = await import('../src/main/store')
    const { homedir } = await import('node:os')
    base = mkdtempSync(path.join(tmpdir(), 'cookrew-desktop-'))
    const store = new WorkspaceStore(path.join(base, 'data'))
    const [only, ...rest] = store.list().workspaces
    expect(rest).toEqual([])
    expect(only).toMatchObject({ name: 'My Workspace', dir: homedir(), dirs: [homedir()] })
    expect(store.workspaceState(only.id).nodes).toEqual([])
  })
})
