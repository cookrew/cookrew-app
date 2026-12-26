import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  HerdrHostMultiplexer,
  agentKind,
  agentPidOf,
  bootCommand,
  envArgs,
  herdrServerSpawnSpec,
  parseEnvelope,
  parsePaneList,
  parsePaneListStrict,
  toScrollState,
  wearsCard,
  type AsyncCliRunner
} from '../src/main/herdr-host-multiplexer'
import { selectMultiplexers } from '../src/main/multiplexer-select'
import { sanitizeAgentEnv } from '../src/main/multiplexer'
import type { AttachSpec, CommandRunner, Multiplexer } from '../src/main/multiplexer'

/**
 * This backend reverses an earlier "herdr cannot host" verdict. The reversal
 * rests on measurements, so the tests that encode those measurements are the
 * ones that matter most here — particularly the two capabilities that were
 * previously recorded as false.
 */

const SPEC: AttachSpec = {
  sessionName: 'cookrew_abc',
  command: 'claude --permission-mode bypassPermissions',
  shell: '/bin/zsh',
  terminalId: 'abc-123',
  socketPath: '/tmp/sock',
  cliDir: '/tmp/cli',
  path: '/tmp/cli:/usr/bin',
  cwd: '/work/repo'
}

const PANE_LIST = (panes: unknown[]): string =>
  JSON.stringify({ id: 'cli:pane:list', result: { type: 'pane_list', panes } })

interface Call {
  file: string
  args: string[]
}

/** Records every invocation and replies from a scripted table. */
function fakeRunner(replies: Record<string, string> = {}): CommandRunner & { calls: Call[] } {
  const calls: Call[] = []
  const key = (args: string[]): string => args.slice(0, 2).join(' ')
  return {
    calls,
    run: (file, args) => {
      calls.push({ file, args })
      const reply = replies[key(args)]
      if (reply === undefined) throw new Error(`no scripted reply for ${key(args)}`)
      return reply
    },
    runQuiet: (file, args) => {
      calls.push({ file, args })
    },
    probe: (file, args) => {
      calls.push({ file, args })
      return true
    }
  }
}

const mux = (replies?: Record<string, string>): HerdrHostMultiplexer =>
  new HerdrHostMultiplexer({
    session: 'cookrewtest',
    configPath: '/tmp/cookrew/config.toml',
    runner: fakeRunner(replies)
  })

describe('capabilities — the two that were previously recorded as false', () => {
  it('CAN attach: `agent attach` is pane-scoped, echoes, and carries no chrome', () => {
    // Measured against a Cookrew-owned chrome-free config: 27ms echo latency,
    // 0 bytes over 3s idle, no other pane's content, no herdr UI words.
    expect(mux().capabilities.attach).toBe(true)
  })

  it('DOES persist across restart — the only reason to run a multiplexer', () => {
    // Measured: the herdr session outlived its client being killed.
    expect(mux().capabilities.persistsAcrossRestart).toBe(true)
  })

  it('has monotonic history — scrollback depth rises with the session', () => {
    expect(mux().capabilities.monotonicHistory).toBe(true)
  })

  it('admits it cannot search: protocol 19 has no copy-mode', () => {
    // The one thing tmux does that herdr does not. Declaring it false lets the
    // UI hide the affordance rather than silently no-op.
    expect(mux().capabilities.copyModeSearch).toBe(false)
  })
})

describe('server launch resource floor', () => {
  it('raises the descriptor limit before a long-lived Unix server starts', () => {
    expect(herdrServerSpawnSpec('darwin')).toEqual({
      file: '/bin/sh',
      args: ['-c', 'ulimit -n 4096 2>/dev/null || true; exec "$0" server', 'herdr']
    })
  })

  it('keeps the direct launch on Windows, where /bin/sh is absent', () => {
    expect(herdrServerSpawnSpec('win32')).toEqual({ file: 'herdr', args: ['server'] })
  })
})

describe('the pane label IS the session name', () => {
  const listing = PANE_LIST([
    { pane_id: 'w1:p1', label: 'cookrew_abc' },
    { pane_id: 'w1:p2', label: null },
    { pane_id: 'w1:p3', label: 'someone_elses_pane' }
  ])

  it('finds a session by label, so no id-mapping store is needed', () => {
    expect(mux({ 'pane list': listing }).sessionExists('cookrew_abc')).toBe(true)
    expect(mux({ 'pane list': listing }).sessionExists('cookrew_nope')).toBe(false)
  })

  it('lists only LABELLED panes — an unlabelled pane is not a Cookrew session', () => {
    // pty.ts's orphan reaper filters these again by naming, but a null label
    // must never surface as a session name in the first place.
    expect(mux({ 'pane list': listing }).listSessions()).toEqual([
      'cookrew_abc',
      'someone_elses_pane'
    ])
  })

  it('names the focused pane, so idle sleep never ends what a person is looking at', () => {
    // agent-sleep.ts: Cookrew's viewer count cannot see the owner's own herdr
    // client or Alma on the phone; herdr's `focused` flag can.
    const focused = PANE_LIST([
      { pane_id: 'w1:p1', label: 'cookrew_abc', focused: true },
      { pane_id: 'w1:p2', label: 'cookrew_def', focused: false },
      { pane_id: 'w1:p3', label: null, focused: true }
    ])
    expect(mux({ 'pane list': focused }).focusedSessions()).toEqual(['cookrew_abc'])
  })

  it('kills by resolving the label to a pane id', () => {
    const runner = fakeRunner({ 'pane list': listing })
    new HerdrHostMultiplexer({
      session: 'cookrewtest',
      configPath: '/c',
      runner
    }).killSession('cookrew_abc')
    expect(runner.calls.at(-1)).toEqual({ file: 'herdr', args: ['pane', 'close', 'w1:p1'] })
  })

  it('kills NOTHING when the label is absent — never closes a stranger pane', () => {
    const runner = fakeRunner({ 'pane list': listing })
    new HerdrHostMultiplexer({ session: 'cookrewtest', configPath: '/c', runner }).killSession('cookrew_x')
    expect(runner.calls.some((c) => c.args[0] === 'pane' && c.args[1] === 'close')).toBe(false)
  })
})

describe('ensureSession — idempotence IS the persistence guarantee', () => {
  it('does NOTHING when the pane already exists, so a live agent is reattached', () => {
    // The load-bearing assertion of this file: re-running the boot command on
    // an existing pane would kill and restart the user's agent on every app
    // launch, which is the exact opposite of what persistence means.
    const runner = fakeRunner({
      'pane list': PANE_LIST([{ pane_id: 'w1:p1', label: 'cookrew_abc' }]),
      // The pane must LOOK live: ensureSession now verifies the agent is
      // actually running before trusting the label (the husk fix).
      'pane process-info': JSON.stringify({
      result: { process_info: { shell_pid: 7, foreground_processes: [{ argv: ['claude'], argv0: 'claude', name: 'claude', pid: 7 }] } }
    }),
      '-o args=': 'claude --permission-mode bypassPermissions'
    })
    new HerdrHostMultiplexer({ session: 'cookrewtest', configPath: '/c', runner }).ensureSession(SPEC)
    const mutating = runner.calls.filter((c) => ['split', 'send-text', 'send-keys'].includes(c.args[1]))
    expect(mutating).toEqual([])
  })

  it('creates, LABELS, then boots — in that order', () => {
    const runner = fakeRunner({
      'pane list': PANE_LIST([{ pane_id: 'w1:p1', label: 'cookrew_other' }]),
      'pane split': JSON.stringify({ result: { pane: { pane_id: 'w1:p9' } } }),
      'pane process-info': JSON.stringify({
      result: { process_info: { shell_pid: 7, foreground_processes: [{ argv: ['claude'], argv0: 'claude', name: 'claude', pid: 7 }] } }
    }),
      '-o args=': 'claude --permission-mode bypassPermissions'
    })
    new HerdrHostMultiplexer({ session: 'cookrewtest', configPath: '/c', runner }).ensureSession(SPEC)
    // Only the MUTATIONS are asserted, and only their order. Reads are an
    // implementation detail (adoption looks at the pane list again), and
    // pinning them would make this test fail for changes that break nothing.
    const mutations = runner.calls
      .map((c) => c.args[1])
      .filter((verb) => ['split', 'rename', 'send-text', 'send-keys'].includes(verb))
    // send-keys twice: ctrl+u BEFORE the boot line (clears anything a shell's
    // rc init buffered, so a retype can never stack), then the enter.
    expect(mutations).toEqual(['split', 'rename', 'send-keys', 'send-text', 'send-keys'])
  })

  it('labels BEFORE booting so a failed boot leaves a findable pane, not an orphan', () => {
    const runner = fakeRunner({
      'pane list': PANE_LIST([{ pane_id: 'w1:p1', label: 'cookrew_other' }]),
      'pane split': JSON.stringify({ result: { pane: { pane_id: 'w1:p9' } } }),
      'pane process-info': JSON.stringify({
      result: { process_info: { shell_pid: 7, foreground_processes: [{ argv: ['claude'], argv0: 'claude', name: 'claude', pid: 7 }] } }
    }),
      '-o args=': 'claude --permission-mode bypassPermissions'
    })
    new HerdrHostMultiplexer({ session: 'cookrewtest', configPath: '/c', runner }).ensureSession(SPEC)
    const rename = runner.calls.findIndex((c) => c.args[1] === 'rename')
    const boot = runner.calls.findIndex((c) => c.args[1] === 'send-text')
    expect(rename).toBeLessThan(boot)
  })

  it('passes the cwd to herdr — the SERVER creates the pane, not node-pty', () => {
    const runner = fakeRunner({
      'pane list': PANE_LIST([{ pane_id: 'w1:p1', label: 'cookrew_other' }]),
      'pane split': JSON.stringify({ result: { pane: { pane_id: 'w1:p9' } } }),
      'pane process-info': JSON.stringify({
      result: { process_info: { shell_pid: 7, foreground_processes: [{ argv: ['claude'], argv0: 'claude', name: 'claude', pid: 7 }] } }
    }),
      '-o args=': 'claude --permission-mode bypassPermissions'
    })
    new HerdrHostMultiplexer({ session: 'cookrewtest', configPath: '/c', runner }).ensureSession(SPEC)
    const split = runner.calls.find((c) => c.args[1] === 'split')!
    expect(split.args).toContain('--cwd')
    expect(split.args[split.args.indexOf('--cwd') + 1]).toBe('/work/repo')
  })

  it('creates a WORKSPACE for the first terminal — split needs something to split', () => {
    // An isolated herdr session starts with zero panes, and `pane split` there
    // fails with pane_not_found. Measured against a real server; without this
    // branch the very first Cookrew terminal could never start.
    const runner = fakeRunner({
      'pane list': PANE_LIST([]),
      'workspace create': JSON.stringify({ result: { root_pane: { pane_id: 'w1:p1' } } }),
      'pane process-info': JSON.stringify({
      result: { process_info: { shell_pid: 7, foreground_processes: [{ argv: ['claude'], argv0: 'claude', name: 'claude', pid: 7 }] } }
    }),
      '-o args=': 'claude --permission-mode bypassPermissions'
    })
    new HerdrHostMultiplexer({ session: 'cookrewtest', configPath: '/c', runner }).ensureSession(SPEC)
    expect(runner.calls.some((c) => c.args[0] === 'workspace' && c.args[1] === 'create')).toBe(true)
    expect(runner.calls.some((c) => c.args[1] === 'split')).toBe(false)
  })

  describe('a new pane gets a TAB of its own, named after its card', () => {
    // Measured live 2026-11-25: panes split off the focused pane shared its
    // tab, the Alma service moved the OLD pane out, and the new card stayed
    // in a tab labelled with its neighbour's name ("Relay" held CI Speed).
    const CARD = { terminalId: 'abc-123', title: '修复', agent: '修复', workspace: 'Cookrew Dev', cwd: '/work/repo' }
    const LIVE = {
      'pane process-info': JSON.stringify({
        result: { process_info: { shell_pid: 7, foreground_processes: [{ argv: ['claude'], argv0: 'claude', name: 'claude', pid: 7 }] } }
      }),
      '-o args=': 'claude --permission-mode bypassPermissions'
    }

    it('creates a labelled, unfocused tab in the panes\' workspace instead of splitting', () => {
      const runner = fakeRunner({
        'pane list': PANE_LIST([{ pane_id: 'w2:p1', label: 'cookrew_other', workspace_id: 'w2', focused: true }]),
        'tab create': JSON.stringify({ result: { tab: { tab_id: 'w2:t9' }, root_pane: { pane_id: 'w2:p9', tab_id: 'w2:t9' } } }),
        ...LIVE
      })
      new HerdrHostMultiplexer({ session: 'cookrewtest', configPath: '/c', runner }).ensureSession({ ...SPEC, card: CARD })
      const create = runner.calls.find((c) => c.args[0] === 'tab' && c.args[1] === 'create')!
      const flag = (name: string): string | undefined => create.args[create.args.indexOf(name) + 1]
      expect(flag('--workspace')).toBe('w2')
      expect(flag('--label')).toBe('修复')
      expect(flag('--cwd')).toBe('/work/repo')
      expect(create.args).toContain('--no-focus')
      expect(create.args).toContain('COOKREW_TERMINAL_ID=abc-123')
      expect(runner.calls.some((c) => c.args[1] === 'split')).toBe(false)
      expect(runner.calls.find((c) => c.args[0] === 'pane' && c.args[1] === 'rename')?.args).toEqual(['pane', 'rename', 'w2:p9', 'cookrew_abc'])
    })

    it('splits as before when herdr cannot create the tab', () => {
      const runner = fakeRunner({
        'pane list': PANE_LIST([{ pane_id: 'w2:p1', label: 'cookrew_other', workspace_id: 'w2' }]),
        'tab create': 'not json',
        'pane split': JSON.stringify({ result: { pane: { pane_id: 'w2:p9' } } }),
        ...LIVE
      })
      new HerdrHostMultiplexer({ session: 'cookrewtest', configPath: '/c', runner }).ensureSession({ ...SPEC, card: CARD })
      expect(runner.calls.find((c) => c.args[0] === 'pane' && c.args[1] === 'rename')?.args).toEqual(['pane', 'rename', 'w2:p9', 'cookrew_abc'])
    })

    it('closes a tab that came back without a pane, then splits', () => {
      const runner = fakeRunner({
        'pane list': PANE_LIST([{ pane_id: 'w2:p1', label: 'cookrew_other', workspace_id: 'w2' }]),
        'tab create': JSON.stringify({ result: { tab: { tab_id: 'w2:t9' } } }),
        'pane split': JSON.stringify({ result: { pane: { pane_id: 'w2:p9' } } }),
        ...LIVE
      })
      new HerdrHostMultiplexer({ session: 'cookrewtest', configPath: '/c', runner }).ensureSession({ ...SPEC, card: CARD })
      const verbs = runner.calls.map((c) => c.args.slice(0, 3).join(' '))
      expect(verbs.indexOf('tab close w2:t9')).toBeGreaterThan(-1)
      expect(verbs.indexOf('tab close w2:t9')).toBeLessThan(verbs.findIndex((v) => v.startsWith('pane split')))
    })

    it('still adopts the server\'s idle starter pane before making a tab', () => {
      const runner = fakeRunner({ 'pane list': PANE_LIST([{ pane_id: 'w2:p1', label: null, workspace_id: 'w2' }]), ...LIVE })
      new HerdrHostMultiplexer({ session: 'cookrewtest', configPath: '/c', runner }).ensureSession({ ...SPEC, card: CARD })
      expect(runner.calls.some((c) => c.args[0] === 'tab' && c.args[1] === 'create')).toBe(false)
    })

    it('never adopts an unlabelled pane an agent runs in (an Alma chat), 2026-12-21', () => {
      const runner = fakeRunner({
        'pane list': PANE_LIST([{ pane_id: 'w2:p262', label: null, agent: 'claude', agent_status: 'working', workspace_id: 'w2' }]),
        'tab create': JSON.stringify({ result: { tab: { tab_id: 'w2:t9' }, root_pane: { pane_id: 'w2:p9', tab_id: 'w2:t9' } } }),
        ...LIVE
      })
      new HerdrHostMultiplexer({ session: 'cookrewtest', configPath: '/c', runner }).ensureSession({ ...SPEC, card: CARD })
      const renames = runner.calls.filter((c) => c.args[0] === 'pane' && c.args[1] === 'rename').map((c) => c.args[2])
      expect(renames).toEqual(['w2:p9'])
    })
  })

  it('REPORTS the agent — without it `agent attach` fails with agent_not_found', () => {
    // Measured: attaching to a pane that merely runs an agent is rejected;
    // herdr resolves attach targets through its agent registry. This is also
    // the seam herdr's own detector corrects on top of.
    const runner = fakeRunner({
      'pane list': PANE_LIST([{ pane_id: 'w1:p1', label: 'cookrew_other' }]),
      'pane split': JSON.stringify({ result: { pane: { pane_id: 'w1:p9' } } }),
      'pane process-info': JSON.stringify({
      result: { process_info: { shell_pid: 7, foreground_processes: [{ argv: ['claude'], argv0: 'claude', name: 'claude', pid: 7 }] } }
    }),
      '-o args=': 'claude --permission-mode bypassPermissions'
    })
    new HerdrHostMultiplexer({ session: 'cookrewtest', configPath: '/c', runner }).ensureSession(SPEC)
    const report = runner.calls.find((c) => c.args[1] === 'report-agent')
    expect(report?.args).toContain('--agent')
    expect(report?.args[report.args.indexOf('--agent') + 1]).toBe('claude')
  })

  it('throws when herdr returns no pane, rather than attaching to nothing', () => {
    const runner = fakeRunner({
      'pane list': PANE_LIST([{ pane_id: 'w1:p1', label: 'cookrew_other' }]),
      'pane split': JSON.stringify({ error: { code: 'nope' } })
    })
    expect(() =>
      new HerdrHostMultiplexer({ session: 'cookrewtest', configPath: '/c', runner }).ensureSession(SPEC)
    ).toThrow(/could not create a pane/)
  })
})

describe('attachSpawn', () => {
  it('attaches to the AGENT, not the session — session attach returns the TUI', () => {
    const m = mux({ 'pane list': PANE_LIST([{ pane_id: 'w1:p7', label: 'cookrew_abc' }]), 'agent get': JSON.stringify({ result: { agent: { agent: 'claude', pane_id: 'w1:p7' } } }) })
    expect(m.attachSpawn(SPEC)).toEqual({
      file: 'herdr',
      args: ['agent', 'attach', 'w1:p7', '--takeover'],
      env: { HERDR_SESSION: 'cookrewtest', HERDR_CONFIG_PATH: '/tmp/cookrew/config.toml' }
    })
  })

  it('TAKES OVER, because Cookrew drops its client by killing the PTY', () => {
    // Measured: a workspace switch or quit SIGKILLs the client, which herdr
    // sees as a client that never detached. Without takeover the next attach
    // does not get the pane and the terminal comes back blank.
    const m = mux({ 'pane list': PANE_LIST([{ pane_id: 'w1:p7', label: 'cookrew_abc' }]), 'agent get': JSON.stringify({ result: { agent: { agent: 'claude', pane_id: 'w1:p7' } } }) })
    expect(m.attachSpawn(SPEC).args).toContain('--takeover')
  })

  it('carries the session env — an env-less attach talks to the WRONG server', () => {
    // Measured in the running app: panes healthy on Cookrew's server, every
    // terminal blank, because the attach resolved the user's default socket
    // (stopped) — HERDR_SESSION selects the server and only the backend
    // knows it. tmux never needed this; its target rides in the argv.
    const m = mux({ 'pane list': PANE_LIST([{ pane_id: 'w1:p7', label: 'cookrew_abc' }]), 'agent get': JSON.stringify({ result: { agent: { agent: 'claude', pane_id: 'w1:p7' } } }) })
    expect(m.attachSpawn(SPEC).env?.HERDR_SESSION).toBe('cookrewtest')
  })

  it('refuses to guess when the pane is missing', () => {
    expect(() => mux({ 'pane list': PANE_LIST([]) }).attachSpawn(SPEC)).toThrow(/ensureSession/)
  })
})

describe('boot command and env', () => {
  it('EXECs the agent so the pane pid IS the agent pid', () => {
    // codex rollout binding resolves the agent by pane pid via lsof; without
    // exec the pid would be the shell's and the binding would find nothing.
    expect(bootCommand(SPEC)).toContain('exec claude --permission-mode bypassPermissions')
    expect(bootCommand(SPEC).endsWith('exec claude --permission-mode bypassPermissions')).toBe(true)
  })

  it('exports the env itself, because an ADOPTED pane cannot be given one', () => {
    // The server's idle starter pane already exists with the server's
    // environment; `pane split --env` can only help panes Cookrew creates.
    // One boot command has to be correct for both paths.
    const boot = bootCommand(SPEC)
    expect(boot).toContain("export COOKREW_TERMINAL_ID='abc-123'")
    expect(boot).toContain("export COOKREW_CLI='/tmp/cli/cookrew'")
    expect(boot).toContain("export PATH='/tmp/cli:/usr/bin'")
  })

  it("starts the agent in the CARD's cwd, even in an adopted pane", () => {
    // 2026-11-04: eight GOAT Team agents ran in goat-testnet/solis-orch while
    // their cards said goat-dev — an adopted idle pane keeps whatever
    // directory it had, and nothing moved the agent. Claude files its
    // transcript by launch directory, so the session observer watched a path
    // that never appeared and every --no-wait ask was interrupted at 60 s.
    const boot = bootCommand(SPEC)
    expect(boot.startsWith("cd '/work/repo'")).toBe(true)
    expect(boot.indexOf("cd '/work/repo'")).toBeLessThan(boot.indexOf('exec '))
    // A husk the launch check could not catch must not start an agent in the wrong folder.
    expect(boot).toContain("cd '/work/repo' || exit 1;")
  })

  it('quotes the cwd so a path cannot break out of the cd', () => {
    const boot = bootCommand({ ...SPEC, cwd: "/tmp/it's; rm -rf ~" })
    expect(boot.startsWith("cd '/tmp/it'\\''s; rm -rf ~'")).toBe(true)
  })

  it('falls back to a login shell when there is no command', () => {
    expect(bootCommand({ ...SPEC, command: '   ' }).endsWith('exec /bin/zsh -l')).toBe(true)
  })

  it('passes env as real herdr env pairs, not an exported-vars shell script', () => {
    const args = envArgs(SPEC)
    expect(args).toContain('COOKREW_TERMINAL_ID=abc-123')
    expect(args).toContain('COOKREW_SOCKET=/tmp/sock')
    expect(args).toContain('COOKREW_CLI=/tmp/cli/cookrew')
    expect(args.filter((a) => a === '--env')).toHaveLength(9)
  })

  it('caps test workers on both roads into a pane: the --env pairs and the boot script', () => {
    expect(envArgs(SPEC)).toContain('VITEST_MAX_FORKS=4')
    expect(envArgs(SPEC)).toContain('VITEST_MIN_FORKS=1')
    expect(bootCommand(SPEC)).toContain("export VITEST_MAX_FORKS='4'")
    expect(bootCommand(SPEC)).toContain("export VITEST_MIN_THREADS='1'")
  })
})

describe('scroll — and the counter that only LOOKS monotonic', () => {
  it('uses max_offset_from_bottom as history: it rises with the session', () => {
    expect(toScrollState({ pane_id: 'p', scroll: { offset_from_bottom: 0, max_offset_from_bottom: 141 } }))
      .toEqual({ scrollRow: null, historySize: 141 })
  })

  it('maps a live pane (offset 0) to NULL, matching tmux', () => {
    // Callers read null as "live". herdr has no copy-mode, so tmux's literal
    // 0 ("at the bottom but browsing") is a state that cannot occur here.
    expect(
      toScrollState({ pane_id: 'p', scroll: { offset_from_bottom: 0, max_offset_from_bottom: 10 } })
        .scrollRow
    ).toBeNull()
  })

  it('reports a real scroll offset when the pane IS scrolled up', () => {
    expect(
      toScrollState({ pane_id: 'p', scroll: { offset_from_bottom: 12, max_offset_from_bottom: 90 } })
        .scrollRow
    ).toBe(12)
  })

  it('ignores `revision` entirely — measured flat at 1 across four bursts', () => {
    // Regression guard for a trap: `revision` reads like an output counter and
    // is not one. Anchoring checkpoints on it would resurrect the degenerate
    // scrollLine bug, so a pane carrying ONLY a revision must yield no history.
    expect(toScrollState({ pane_id: 'p', revision: 7 })).toEqual({
      scrollRow: null,
      historySize: null
    })
  })

  it('answers "no signal" for an unknown session rather than zeros', () => {
    expect(mux({ 'pane list': PANE_LIST([]) }).scrollState('cookrew_gone')).toEqual({
      scrollRow: null,
      historySize: null
    })
  })
})

describe('parsing herdr envelopes', () => {
  it('reads the result out of a success envelope', () => {
    expect(parseEnvelope('{"id":"x","result":{"ok":1}}')).toEqual({ ok: 1 })
  })

  it('treats an error envelope as no signal', () => {
    expect(parseEnvelope('{"id":"x","error":{"code":"server_not_running"}}')).toBeNull()
  })

  it('survives non-JSON output instead of throwing into a call site', () => {
    expect(parseEnvelope('no herdr server is running')).toBeNull()
    expect(parsePaneList('garbage')).toEqual([])
  })
})

describe('parsePaneListStrict — admission answers must be POSITIVE (Sol r8)', () => {
  it('accepts a well-formed pane_list, and zero panes is a VALID answer', () => {
    expect(parsePaneListStrict(PANE_LIST([{ pane_id: 'w1:p1', label: 'cookrew_abc' }])))
      .toEqual([{ pane_id: 'w1:p1', label: 'cookrew_abc' }])
    expect(parsePaneListStrict(PANE_LIST([]))).toEqual([])
  })

  it('rejects everything the lenient parser flattened to [] — the backoff can see it', () => {
    // Each of these used to publish as a "successful" empty inventory,
    // de-admitting every live agent and resetting the failure backoff.
    expect(parsePaneListStrict('garbage')).toBeNull()
    expect(parsePaneListStrict('')).toBeNull()
    expect(parsePaneListStrict('{"id":"x","error":{"code":"internal"}}')).toBeNull()
    expect(parsePaneListStrict('{"id":"x","result":{"type":"pane_list"}}')).toBeNull()
    expect(parsePaneListStrict('{"id":"x","result":{"panes":"nope"}}')).toBeNull()
  })

  it('validates EVERY element — one malformed pane rejects the whole snapshot (Sol r9)', () => {
    // `{"panes":[null]}` used to pass the container check and publish; every
    // later sessionExistsCached then executed `pane.label` and THREW instead
    // of answering the refusal-safe 503.
    expect(parsePaneListStrict(PANE_LIST([null]))).toBeNull()
    expect(parsePaneListStrict(PANE_LIST(['w1:p1']))).toBeNull()
    expect(parsePaneListStrict(PANE_LIST([42]))).toBeNull()
    expect(parsePaneListStrict(PANE_LIST([[]]))).toBeNull()
    // Mixed valid/invalid: the valid pane does not rescue the snapshot — a
    // list herdr half-mangled is not evidence about any pane in it.
    expect(
      parsePaneListStrict(PANE_LIST([{ pane_id: 'w1:p1', label: 'cookrew_abc' }, null]))
    ).toBeNull()
    // Field-type corruption on the fields admission consumes.
    expect(parsePaneListStrict(PANE_LIST([{ label: 'cookrew_abc' }]))).toBeNull() // no identity
    expect(parsePaneListStrict(PANE_LIST([{ pane_id: 42, label: 'cookrew_abc' }]))).toBeNull()
    expect(parsePaneListStrict(PANE_LIST([{ pane_id: '', label: 'cookrew_abc' }]))).toBeNull()
    expect(parsePaneListStrict(PANE_LIST([{ pane_id: 'w1:p1', label: 42 }]))).toBeNull()
    expect(parsePaneListStrict(PANE_LIST([{ pane_id: 'w1:p1', label: {} }]))).toBeNull()
    // …while a null or absent label is a REAL pane state, not corruption.
    expect(parsePaneListStrict(PANE_LIST([{ pane_id: 'w1:p1', label: null }]))).toEqual([
      { pane_id: 'w1:p1', label: null }
    ])
    expect(parsePaneListStrict(PANE_LIST([{ pane_id: 'w1:p1' }]))).toEqual([
      { pane_id: 'w1:p1' }
    ])
  })
})

describe('admission refresh — injectable async seam, strict publish, real backoff (Sol r8)', () => {
  // The refresh's clock is Date.now (cache freshness AND backoff); pin it so
  // the cadence assertions are exact. Timers stay real — the runner resolves
  // in microtasks and `settle` drains them.
  let now: number
  beforeEach(() => {
    now = 1_000_000
    vi.spyOn(Date, 'now').mockImplementation(() => now)
  })
  afterEach(() => {
    vi.restoreAllMocks()
  })

  const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

  /** Scripted async runner: one reply per spawn, last reply repeats. */
  function admissionHarness(replies: Array<string | Error>): {
    backend: HerdrHostMultiplexer
    spawns: () => number
  } {
    let spawned = 0
    const asyncRunner: AsyncCliRunner = (args) => {
      expect(args).toEqual(['pane', 'list'])
      const reply = replies[Math.min(spawned, replies.length - 1)]
      spawned += 1
      return reply instanceof Error ? Promise.reject(reply) : Promise.resolve(reply)
    }
    const backend = new HerdrHostMultiplexer({
      session: 'cookrewtest',
      configPath: '/c',
      runner: fakeRunner(),
      asyncRunner
    })
    return { backend, spawns: () => spawned }
  }

  it('malformed exit-0 stdout takes the failure backoff — never a published empty inventory', async () => {
    const { backend, spawns } = admissionHarness(['total garbage, exit 0'])
    expect(backend.sessionExistsCached('cookrew_abc')).toBe(false)
    // Single-flight: a second ask while the first is in flight spawns nothing.
    backend.sessionExistsCached('cookrew_abc')
    expect(spawns()).toBe(1)
    await settle()

    // Inside the 5s backoff window: no cache was published, and no amount of
    // asking respawns the child.
    now += 4_999
    for (let i = 0; i < 10; i += 1) expect(backend.sessionExistsCached('cookrew_abc')).toBe(false)
    expect(spawns()).toBe(1)

    // Past the backoff, the refresh is allowed again.
    now += 2
    backend.sessionExistsCached('cookrew_abc')
    expect(spawns()).toBe(2)
  })

  it('a malformed pane ELEMENT takes the failure backoff, and recovery publishes the real inventory (Sol r9)', async () => {
    const { backend, spawns } = admissionHarness([
      PANE_LIST([null]),
      PANE_LIST([{ pane_id: 'w1:p1', label: 'cookrew_abc' }])
    ])
    backend.sessionExistsCached('cookrew_abc')
    await settle()
    expect(spawns()).toBe(1)

    // Nothing was published: asking again neither crashes on the null pane
    // nor respawns inside the 5s failure backoff.
    now += 4_999
    for (let i = 0; i < 10; i += 1) expect(backend.sessionExistsCached('cookrew_abc')).toBe(false)
    expect(spawns()).toBe(1)

    // Past the backoff the refresh recovers and the REAL inventory answers.
    now += 2
    backend.sessionExistsCached('cookrew_abc')
    expect(spawns()).toBe(2)
    await settle()
    expect(backend.sessionExistsCached('cookrew_abc')).toBe(true)
  })

  it('a herdr ERROR envelope is a failure too, and recovery publishes the real inventory', async () => {
    const { backend, spawns } = admissionHarness([
      '{"id":"x","error":{"code":"internal"}}',
      PANE_LIST([{ pane_id: 'w1:p1', label: 'cookrew_abc' }])
    ])
    backend.sessionExistsCached('cookrew_abc')
    await settle()
    expect(spawns()).toBe(1)

    now += 5_001
    // Served stale-empty while the recovery refresh runs behind it…
    expect(backend.sessionExistsCached('cookrew_abc')).toBe(false)
    expect(spawns()).toBe(2)
    await settle()
    // …then the publication answers, with no further spawn (fresh cache).
    expect(backend.sessionExistsCached('cookrew_abc')).toBe(true)
    expect(spawns()).toBe(2)
  })

  it('ZERO panes is a valid publication — normal cadence, no failure backoff', async () => {
    const { backend, spawns } = admissionHarness([PANE_LIST([])])
    backend.sessionExistsCached('cookrew_abc')
    await settle()
    expect(spawns()).toBe(1)

    // Fresh cache: within the 500ms freshness contract nothing respawns.
    now += 400
    expect(backend.sessionExistsCached('cookrew_abc')).toBe(false)
    expect(spawns()).toBe(1)

    // And past it, the refresh runs on the NORMAL cadence — an empty session
    // is not an outage and must not sit behind the 5s failure backoff.
    now += 101
    backend.sessionExistsCached('cookrew_abc')
    expect(spawns()).toBe(2)
  })

  it('a fast-failing child (dead CLI / timeout kill) cannot amplify spawns', async () => {
    const { backend, spawns } = admissionHarness([new Error('spawn herdr ENOENT')])
    backend.sessionExistsCached('cookrew_abc')
    await settle()
    now += 100
    for (let i = 0; i < 25; i += 1) {
      backend.sessionExistsCached('cookrew_abc')
      await settle()
    }
    expect(spawns()).toBe(1)

    now += 5_000
    backend.sessionExistsCached('cookrew_abc')
    expect(spawns()).toBe(2)
  })

  it('primeAdmissionCache rides the bounded async refresh — never the sync runner', async () => {
    // The sync fakeRunner throws on any unscripted `run` and records probes,
    // so a prime that still called readPanes would either throw or show up
    // in `calls`. The async seam answers instead.
    let spawned = 0
    const runner = fakeRunner()
    const backend = new HerdrHostMultiplexer({
      session: 'cookrewtest',
      configPath: '/c',
      runner,
      asyncRunner: () => {
        spawned += 1
        return Promise.resolve(PANE_LIST([{ pane_id: 'w1:p1', label: 'cookrew_abc' }]))
      }
    })
    backend.primeAdmissionCache()
    expect(spawned).toBe(1)
    expect(runner.calls).toEqual([])
    // Cold window: before publication the empty inventory answers (retryable);
    // after it, the primed cache answers with no further spawn.
    await settle()
    expect(backend.sessionExistsCached('cookrew_abc')).toBe(true)
    expect(spawned).toBe(1)
  })
})

describe('selection', () => {
  const unavailableTmux = {
    id: 'tmux',
    capabilities: {
      attach: true,
      copyModeSearch: true,
      monotonicHistory: true,
      persistsAcrossRestart: true
    },
    available: () => false
  } as unknown as Multiplexer

  it('can host — so Windows gets persistence, which `direct` cannot give it', () => {
    const roles = selectMultiplexers({ candidates: [unavailableTmux, mux()] })
    expect(roles.host.id).toBe('herdr')
    expect(roles.host.capabilities.persistsAcrossRestart).toBe(true)
  })
})

describe('attach recovery server lifecycle', () => {
  const livePane = PANE_LIST([
    { pane_id: 'w1:p1', label: 'cookrew_abc', agent: 'claude', agent_status: 'idle' }
  ])
  const replies = {
    'pane list': livePane,
    'pane process-info': JSON.stringify({
      result: { process_info: { shell_pid: 7, foreground_processes: [] } }
    }),
    '-o args=': 'claude --permission-mode bypassPermissions',
    'agent get': JSON.stringify({ result: { agent: { pane_id: 'w1:p1' } } })
  }

  function recoveryBackend(initiallyRunning: boolean): {
    backend: HerdrHostMultiplexer
    starts: () => number
  } {
    const runner = fakeRunner(replies)
    let running = initiallyRunning
    let startCount = 0
    runner.probe = (file, args) => {
      runner.calls.push({ file, args })
      if (args[0] === '--version') return true
      if (args[0] === 'pane' && args[1] === 'list') return running
      return true
    }
    return {
      backend: new HerdrHostMultiplexer({
        session: 'cookrewtest',
        configPath: '/c',
        runner,
        startServer: () => {
          startCount += 1
          running = true
        },
        waitForServerMs: 50,
        settleMs: 0
      }),
      starts: () => startCount
    }
  }

  it('keeps a healthy server and only refreshes the attach path', () => {
    const { backend, starts } = recoveryBackend(true)
    backend.recoverAttach(SPEC)
    expect(starts()).toBe(0)
  })

  it('starts the Cookrew herdr server when it is actually unavailable', () => {
    const { backend, starts } = recoveryBackend(false)
    backend.recoverAttach(SPEC)
    expect(starts()).toBe(1)
    expect(backend.serverAlive()).toBe(true)
  })
})

describe('agentKind — the label reported to herdr', () => {
  it('is the command binary — herdr kinds share the agent binary names', () => {
    expect(agentKind('claude --permission-mode bypassPermissions')).toBe('claude')
    expect(agentKind('/opt/homebrew/bin/codex resume')).toBe('codex')
    expect(agentKind('opencode')).toBe('opencode')
  })

  it('never reports an empty label — report-agent requires one', () => {
    expect(agentKind('   ')).toBe('shell')
    expect(agentKind('')).toBe('shell')
  })
})

describe('panePid', () => {
  it('passes the pane as a FLAG — positionally herdr answers "unknown option"', () => {
    // This returned null for every pane until it was measured live, which
    // would have silently broken codex rollout binding (resolved by pane pid).
    const runner = fakeRunner({
      'pane list': PANE_LIST([{ pane_id: 'w1:p1', label: 'cookrew_abc' }]),
      'pane process-info': JSON.stringify({
        result: { process_info: { shell_pid: 4242, foreground_processes: [{ pid: 99 }] } }
      })
    })
    const m = new HerdrHostMultiplexer({ session: 'cookrewtest', configPath: '/c', runner })
    expect(m.panePid('cookrew_abc')).toBe(4242)
    const call = runner.calls.find((c) => c.args[1] === 'process-info')!
    expect(call.args).toContain('--pane')
  })

  it('is null for an unknown session rather than a wrong pid', () => {
    expect(mux({ 'pane list': PANE_LIST([]) }).panePid('cookrew_gone')).toBeNull()
  })
})

describe('paneAgentPid', () => {
  it('names the agent a pane\'s shell started, not the shell (measured on an Alma chat, 2026-12-21)', () => {
    const runner = fakeRunner({
      'pane list': PANE_LIST([{ pane_id: 'w2:p262', label: 'cookrew_abc' }]),
      'pane process-info': JSON.stringify({
        result: { process_info: { shell_pid: 48788, foreground_process_group_id: 48852, foreground_processes: [{ pid: 48882 }, { pid: 48852 }] } }
      })
    })
    expect(new HerdrHostMultiplexer({ session: 'cookrewtest', configPath: '/c', runner }).paneAgentPid('cookrew_abc')).toBe(48852)
  })

  it('agentPidOf falls back to the shell, then the first foreground process', () => {
    expect(agentPidOf({ shell_pid: 4242, foreground_processes: [{ pid: 99 }] })).toBe(4242)
    expect(agentPidOf({ foreground_processes: [{ pid: 99 }] })).toBe(99)
    expect(agentPidOf({ foreground_process_group_id: 0, shell_pid: 7 })).toBe(7)
    expect(agentPidOf(null)).toBeNull()
  })
})

describe('husk recovery — a restored label is not a recovered agent', () => {
  // herdr persists pane LAYOUT, not processes: when its server dies, agents
  // die with it, and the next server restores each pane as a fresh shell
  // wearing the old label. Measured live; scratchpad/herdr-server-restart-probe
  // is the end-to-end version of these tests.
  const husk = (processInfo: string | undefined, rootArgs?: string): ReturnType<typeof fakeRunner> =>
    fakeRunner({
      'pane list': PANE_LIST([{ pane_id: 'w1:p1', label: 'cookrew_abc' }]),
      ...(processInfo === undefined ? {} : { 'pane process-info': processInfo }),
      ...(rootArgs === undefined ? {} : { '-o args=': rootArgs })
    })
  const shellInfo = JSON.stringify({
    result: {
      process_info: {
        shell_pid: 9,
        foreground_processes: [{ argv: ['-zsh'], argv0: 'zsh', name: 'zsh', pid: 9 }]
      }
    }
  })

  it('REBOOTS the existing pane when its ROOT process is a bare shell', () => {
    const runner = husk(shellInfo, '-zsh')
    new HerdrHostMultiplexer({ session: 'cookrewtest', configPath: '/c', runner, settleMs: 10 })
      .ensureSession(SPEC)
    // Into the SAME pane — no split, no new workspace, and the typed boot.
    expect(runner.calls.some((c) => c.args[1] === 'send-text' && c.args[2] === 'w1:p1')).toBe(true)
    expect(runner.calls.some((c) => c.args[1] === 'split')).toBe(false)
    expect(runner.calls.some((c) => c.args[0] === 'workspace')).toBe(false)
  })

  it('refuses before any boot is typed when its folder is gone: nothing may start wherever the pane was', () => {
    const runner = husk(shellInfo, '-zsh')
    const mux = new HerdrHostMultiplexer({ session: 'cookrewtest', configPath: '/c', runner, settleMs: 10, folderGone: () => true })
    expect(() => mux.ensureSession(SPEC)).toThrow(/folder/)
    expect(runner.calls.some((c) => c.args[1] === 'send-text')).toBe(false)
  })

  it('re-REPORTS the agent after a husk reboot — registration died with the server', () => {
    const runner = husk(shellInfo, '-zsh')
    new HerdrHostMultiplexer({ session: 'cookrewtest', configPath: '/c', runner, settleMs: 10 })
      .ensureSession(SPEC)
    expect(runner.calls.some((c) => c.args[1] === 'report-agent')).toBe(true)
  })

  it('does NOT reboot when the expected agent is visible in the pane argv', () => {
    // argv containment, not argv0 equality: script-wrapper agents exec through
    // an interpreter, so a live claude pane can report argv0 `node`.
    const live = husk(
      JSON.stringify({
        result: {
          process_info: {
            shell_pid: 7,
            foreground_processes: [
              { argv: ['node', '/usr/local/bin/claude'], argv0: 'node', name: 'node', pid: 7 }
            ]
          }
        }
      })
    )
    new HerdrHostMultiplexer({ session: 'cookrewtest', configPath: '/c', runner: live, settleMs: 10 })
      .ensureSession(SPEC)
    expect(live.calls.some((c) => c.args[1] === 'send-text')).toBe(false)
  })

  it('does NOT mistake an rc-init child process for a husk OR a live agent', () => {
    // The restored shell's rc runs children like `git` (prompt frameworks).
    // "Not a shell" once meant "must be the agent" and silently skipped
    // recovery; the fix polls for a POSITIVE identification and, absent one,
    // refuses to type. Typing needs a license, and ambiguity is not one.
    const rcInit = husk(
      JSON.stringify({
        result: {
          process_info: {
            shell_pid: 9,
            foreground_processes: [{ argv: ['git', 'status'], argv0: 'git', name: 'git', pid: 11 }]
          }
        }
      })
    )
    new HerdrHostMultiplexer({ session: 'cookrewtest', configPath: '/c', runner: rcInit, settleMs: 10 })
      .ensureSession(SPEC)
    expect(rcInit.calls.some((c) => c.args[1] === 'send-text')).toBe(false)
  })

  it('does not spend a settle window on a positively identified different live root', () => {
    // Command edits and harness migrations can leave a pane whose live root is
    // not the node's current expected agent. That is ambiguous, but it is not
    // permission to type a boot command. One reading already proves the only
    // safe verdict (leave it alone), so polling for 2s per terminal is pure
    // switch latency and used to compound to 16.4s for eight panes.
    const differentAgent = fakeRunner({
      'pane list': PANE_LIST([
        { pane_id: 'w1:p1', label: 'cookrew_abc', agent: 'claude', agent_status: 'idle' }
      ]),
      'pane process-info': JSON.stringify({ result: { process_info: { shell_pid: 7 } } }),
      '-o args=': 'claude --permission-mode bypassPermissions --resume existing'
    })
    new HerdrHostMultiplexer({
      session: 'cookrewtest',
      configPath: '/c',
      runner: differentAgent,
      settleMs: 100
    }).ensureSession({ ...SPEC, command: 'codex' })

    expect(differentAgent.calls.filter((c) => c.args[1] === 'process-info')).toHaveLength(1)
    expect(differentAgent.calls.filter((c) => c.file === 'ps')).toHaveLength(1)
    expect(differentAgent.calls.some((c) => c.args[1] === 'send-text')).toBe(false)
  })

  it('shares one pane-list snapshot across a warm attach batch', () => {
    const runner = fakeRunner({
      'pane list': PANE_LIST([
        { pane_id: 'w1:p1', label: 'cookrew_abc', agent: 'claude', agent_status: 'idle' }
      ]),
      'pane process-info': JSON.stringify({ result: { process_info: { shell_pid: 7 } } }),
      '-o args=': 'claude --permission-mode bypassPermissions',
      'agent get': JSON.stringify({ result: { agent: { agent: 'claude', pane_id: 'w1:p1' } } })
    })
    const backend = new HerdrHostMultiplexer({ session: 'cookrewtest', configPath: '/c', runner })

    backend.beginAttachBatch()
    const setupLists = runner.calls.filter(
      (c) => c.args[0] === 'pane' && c.args[1] === 'list'
    ).length
    backend.sessionExists(SPEC.sessionName)
    backend.ensureSession(SPEC)
    backend.attachSpawn(SPEC)
    backend.sessionExists(SPEC.sessionName)
    expect(runner.calls.filter((c) => c.args[0] === 'pane' && c.args[1] === 'list')).toHaveLength(
      setupLists
    )
    backend.endAttachBatch()

    expect(backend.sessionExists(SPEC.sessionName)).toBe(true)
    expect(runner.calls.filter((c) => c.args[0] === 'pane' && c.args[1] === 'list')).toHaveLength(
      setupLists + 1
    )
  })

  it('refuses to act when process-info is unanswerable', () => {
    // The fake runner throws on unscripted `run` calls, which is exactly the
    // shape of a transiently erroring process-info after a server restart.
    const runner = husk(undefined)
    new HerdrHostMultiplexer({ session: 'cookrewtest', configPath: '/c', runner, settleMs: 10 })
      .ensureSession(SPEC)
    expect(runner.calls.some((c) => c.args[1] === 'send-text')).toBe(false)
  })

  it('never reboots a terminal whose command IS a shell — its husk is indistinguishable', () => {
    const runner = husk(shellInfo, '-zsh')
    new HerdrHostMultiplexer({ session: 'cookrewtest', configPath: '/c', runner, settleMs: 10 })
      .ensureSession({ ...SPEC, command: '' })
    expect(runner.calls.some((c) => c.args[1] === 'send-text')).toBe(false)
  })
})

describe('a shell slow in its rc init — queued keys are not dropped keys', () => {
  // 2026-11-01: an oh-my-zsh compinit held fresh panes for 10-30 s. The root
  // stayed a bare shell, so the boot line was retyped every beat; the shell ran
  // the first copy and the agent read the rest as its first message.
  const BOOT_LINE = '% clear; exec sh /tmp/cli/boot-cookrew_abc.sh'
  const slowShell = (screens: string[]): ReturnType<typeof fakeRunner> => {
    const base = fakeRunner({
      'pane list': PANE_LIST([{ pane_id: 'w1:p1', label: 'cookrew_abc' }]),
      'pane process-info': JSON.stringify({
        result: {
          process_info: {
            shell_pid: 9,
            foreground_processes: [{ argv: ['-zsh'], argv0: 'zsh', name: 'zsh', pid: 9 }]
          }
        }
      }),
      '-o args=': '-zsh'
    })
    let reads = 0
    return {
      ...base,
      run: (file, args) => {
        if (args[0] !== 'pane' || args[1] !== 'read') return base.run(file, args)
        base.calls.push({ file, args })
        return screens[Math.min(reads++, screens.length - 1)]
      }
    }
  }
  const boots = (screens: string[]): number => {
    const runner = slowShell(screens)
    new HerdrHostMultiplexer({ session: 'cookrewtest', configPath: '/c', runner, settleMs: 10 })
      .ensureSession(SPEC)
    return runner.calls.filter((c) => c.args[1] === 'send-text').length
  }

  it('types the boot line ONCE while it stands last on the screen, queued', () => {
    expect(boots([`Last login: Sun Nov  1 19:40:00\n${BOOT_LINE}\n\n`])).toBe(1)
  })

  it('still retypes when the line never showed — those keys WERE dropped', () => {
    expect(boots(['%'])).toBeGreaterThan(1)
  })

  it('retypes once a prompt stands under the line — the shell flushed what it queued', () => {
    expect(boots([`${BOOT_LINE}\n%`])).toBeGreaterThan(1)
  })

  it('does not take a dead agent\'s boot line on a husk for this attempt\'s', () => {
    expect(boots([`${BOOT_LINE}\nagent output\n%`])).toBeGreaterThan(1)
  })

  it('the boot script drops queued input before the agent can read it', () => {
    const boot = bootCommand(SPEC)
    expect(boot).toContain("perl -MPOSIX -e 'tcflush(0, TCIFLUSH)' 2>/dev/null; exec claude")
    expect(boot.endsWith('exec claude --permission-mode bypassPermissions')).toBe(true)
  })
})

describe('attachSpawn never hands out an argv that exits instantly', () => {
  // `agent attach` on an unresolvable target prints agent_not_found and exits
  // within milliseconds — and near-instant PTY exits land in node-pty's known
  // native crash window (Napi::Error in the exit ThreadSafeFunction, libc++
  // abort). This is the 2026-08-08 launch crash, so the registry entry is
  // verified — and repaired — before the argv leaves the backend.
  it('re-reports the agent when the registry no longer resolves the pane', () => {
    const runner = fakeRunner({
      'pane list': PANE_LIST([{ pane_id: 'w1:p7', label: 'cookrew_abc' }])
      // 'agent get' deliberately unscripted: the throw IS the unresolvable case.
    })
    new HerdrHostMultiplexer({ session: 'cookrewtest', configPath: '/c', runner, settleMs: 10 })
      .attachSpawn(SPEC)
    const report = runner.calls.find((c) => c.args[1] === 'report-agent')
    expect(report?.args[2]).toBe('w1:p7')
  })

  it('does NOT re-report when the agent already resolves', () => {
    const runner = fakeRunner({
      'pane list': PANE_LIST([{ pane_id: 'w1:p7', label: 'cookrew_abc' }]),
      'agent get': JSON.stringify({ result: { agent: { agent: 'claude' } } })
    })
    new HerdrHostMultiplexer({ session: 'cookrewtest', configPath: '/c', runner, settleMs: 10 })
      .attachSpawn(SPEC)
    expect(runner.calls.some((c) => c.args[1] === 'report-agent')).toBe(false)
  })
})

describe('attachability is re-established on EVERY attach', () => {
  const HEALTHY = JSON.stringify({
    result: {
      process_info: {
        shell_pid: 7,
        foreground_processes: [{ argv: ['claude'], argv0: 'claude', name: 'claude', pid: 7 }]
      }
    }
  })

  it('re-reports the agent for a healthy EXISTING pane', () => {
    // The bug this guards: herdr restores panes from disk across a server
    // restart WITHOUT their agent registration, while the process keeps
    // running. `agent attach` resolves through that registry, so the pane
    // becomes permanently unattachable — terminal never opens, transcript
    // never renders. Measured live: 5 of 17 panes in that state.
    const runner = fakeRunner({
      'pane list': PANE_LIST([{ pane_id: 'w1:p1', label: 'cookrew_abc', agent: 'claude' }]),
      'pane process-info': HEALTHY
    })
    new HerdrHostMultiplexer({ session: 'cookrewtest', configPath: '/c', runner }).ensureSession(SPEC)
    expect(runner.calls.some((c) => c.args[1] === 'report-agent')).toBe(true)
  })

  it('still does NOT reboot the agent while re-reporting', () => {
    // Re-registering must not become a second way to restart a live agent.
    const runner = fakeRunner({
      'pane list': PANE_LIST([{ pane_id: 'w1:p1', label: 'cookrew_abc', agent: 'claude' }]),
      'pane process-info': HEALTHY
    })
    new HerdrHostMultiplexer({ session: 'cookrewtest', configPath: '/c', runner }).ensureSession(SPEC)
    const mutating = runner.calls.filter((c) => ['split', 'send-text', 'send-keys'].includes(c.args[1]))
    expect(mutating).toEqual([])
  })

  it('preserves the state herdr already holds instead of asserting idle', () => {
    // Cookrew feeds this state into turn-tracker now. Claiming `idle` over a
    // working agent would end the turn early and mint a checkpoint from a
    // half-written reply.
    const runner = fakeRunner({
      'pane list': PANE_LIST([
        { pane_id: 'w1:p1', label: 'cookrew_abc', agent: 'claude', agent_status: 'working' }
      ]),
      'pane process-info': HEALTHY
    })
    new HerdrHostMultiplexer({ session: 'cookrewtest', configPath: '/c', runner }).ensureSession(SPEC)
    const report = runner.calls.find((c) => c.args[1] === 'report-agent')!
    expect(report.args[report.args.indexOf('--state') + 1]).toBe('working')
  })

  it('falls back to `unknown`, never a guessed idle', () => {
    const runner = fakeRunner({
      'pane list': PANE_LIST([
        { pane_id: 'w1:p1', label: 'cookrew_abc', agent: 'claude', agent_status: 'unknown' }
      ]),
      'pane process-info': HEALTHY
    })
    new HerdrHostMultiplexer({ session: 'cookrewtest', configPath: '/c', runner }).ensureSession(SPEC)
    const report = runner.calls.find((c) => c.args[1] === 'report-agent')!
    expect(report.args[report.args.indexOf('--state') + 1]).toBe('unknown')
  })

  it('keeps the agent herdr recorded over one derived from the command', () => {
    // A node whose command was edited must not have its restored registration
    // relabelled to something the pane is not running.
    const runner = fakeRunner({
      'pane list': PANE_LIST([{ pane_id: 'w1:p1', label: 'cookrew_abc', agent: 'codex' }]),
      'pane process-info': HEALTHY
    })
    new HerdrHostMultiplexer({ session: 'cookrewtest', configPath: '/c', runner }).ensureSession({
      ...SPEC,
      command: 'claude --permission-mode bypassPermissions'
    })
    const report = runner.calls.find((c) => c.args[1] === 'report-agent')!
    expect(report.args[report.args.indexOf('--agent') + 1]).toBe('codex')
  })
})

describe('boot retype discipline — junk in a live agent is worse than a husk', () => {
  const BARE_ZSH = { argv: ['-zsh'], argv0: 'zsh', name: 'zsh', pid: 9 }
  // Live incident (2026-08-09): the first type landed and booted the agent,
  // but agents boot SLOWLY, so a cadence-based retype fired again and put
  // `clear; exec sh ...` into the freshly booted claude's input box. Retyping
  // is licensed ONLY by positive evidence of a drop: a bare shell still at
  // its prompt a beat after being told to exec the agent.
  it('does NOT retype once the pane shows the boot chain starting (`other`)', () => {
    // Stateful on purpose: a bare shell until the first type lands, then the
    // boot chain (npm exec wrapper) — the live shape of a slow agent boot.
    // A bare prompt is the shell ALONE in front (measured shape); an empty
    // foreground is no reading, and licenses no typing.
    const shellInfo = JSON.stringify({
      result: { process_info: { shell_pid: 9, foreground_processes: [BARE_ZSH] } }
    })
    const bootingInfo = JSON.stringify({
      result: { process_info: { shell_pid: 9, foreground_processes: [] } }
    })
    let typed = false
    const calls: Call[] = []
    const runner: CommandRunner & { calls: Call[] } = {
      calls,
      run: (file, args) => {
        calls.push({ file, args })
        const key = args.slice(0, 2).join(' ')
        if (key === 'pane list') return PANE_LIST([{ pane_id: 'w1:p1', label: 'cookrew_abc' }])
        if (key === 'pane process-info') return typed ? bootingInfo : shellInfo
        // The root witness: a bare shell until the type lands, then this
        // session's boot script — 'booting', which must NOT be retyped over.
        if (key === '-o args=') return typed ? 'sh /tmp/cli/boot-cookrew_abc.sh' : '-zsh'
        throw new Error(`no scripted reply for ${key}`)
      },
      runQuiet: (file, args) => {
        calls.push({ file, args })
        if (args[1] === 'send-text') typed = true
      },
      probe: (file, args) => {
        calls.push({ file, args })
        return true
      }
    }
    new HerdrHostMultiplexer({ session: 'cookrewtest', configPath: '/c', runner, settleMs: 10 })
      .ensureSession(SPEC)
    const types = calls.filter((c) => c.args[1] === 'send-text')
    expect(types.length).toBe(1)
  })

  // settleMs sets the whole retype window (six of it): at 10 a busy runner spends it on one look.
  it('DOES retype while the pane still shows a bare shell — the keys were dropped', () => {
    const runner = fakeRunner({
      'pane list': PANE_LIST([{ pane_id: 'w1:p1', label: 'cookrew_abc' }]),
      'pane process-info': JSON.stringify({
        result: { process_info: { shell_pid: 9, foreground_processes: [BARE_ZSH] } }
      }),
      '-o args=': '-zsh'
    })
    new HerdrHostMultiplexer({ session: 'cookrewtest', configPath: '/c', runner, settleMs: 100 })
      .ensureSession(SPEC)
    const types = runner.calls.filter((c) => c.args[1] === 'send-text')
    expect(types.length).toBeGreaterThan(1)
  })
})

describe('sanitizeAgentEnv — the launcher session must not leak into agents', () => {
  it('strips Claude Code session markers, keeps everything else', () => {
    const clean = sanitizeAgentEnv({
      CLAUDE_CODE_CHILD_SESSION: '1',
      CLAUDECODE: '1',
      CLAUDE_PID: '123',
      CLAUDE_EFFORT: 'high',
      CLAUDE_CODE_ENTRYPOINT: 'cli',
      PATH: '/usr/bin',
      HERDR_SESSION: 'cookrew'
    })
    // A claude inheriting CHILD_SESSION turns OFF transcript saving: session
    // files freeze and file-backed checkpoints stop advancing (measured live
    // across every pane — the frozen-at-376 ledger).
    expect(clean.CLAUDE_CODE_CHILD_SESSION).toBeUndefined()
    expect(clean.CLAUDECODE).toBeUndefined()
    expect(clean.CLAUDE_PID).toBeUndefined()
    expect(clean.CLAUDE_EFFORT).toBeUndefined()
    expect(clean.CLAUDE_CODE_ENTRYPOINT).toBeUndefined()
    expect(clean.PATH).toBe('/usr/bin')
    expect(clean.HERDR_SESSION).toBe('cookrew')
  })
})

describe('sanitizeAgentEnv — what a person set on purpose reaches the agent (C-4)', () => {
  it('passes CLAUDE_CODE_ settings when no Claude session launched this app: they can only be the person’s', () => {
    const clean = sanitizeAgentEnv({ CLAUDE_CODE_SIMPLE: '1', CLAUDE_CODE_DISABLE_UNKNOWN_MODEL_WINDOW_ENFORCEMENT: '1', PATH: '/usr/bin' })
    expect(clean.CLAUDE_CODE_SIMPLE).toBe('1')
    expect(clean.CLAUDE_CODE_DISABLE_UNKNOWN_MODEL_WINDOW_ENFORCEMENT).toBe('1')
  })

  it('still takes out a session’s own markers, wherever they came from', () => {
    const clean = sanitizeAgentEnv({ CLAUDE_CODE_CHILD_SESSION: '1', CLAUDE_CODE_ENTRYPOINT: 'cli', CLAUDE_CODE_SSE_PORT: '1234', CLAUDE_CODE_SESSION_ID: 'x', CLAUDE_CODE_SIMPLE: '1' })
    expect(Object.keys(clean)).toEqual(['CLAUDE_CODE_SIMPLE'])
  })

  it('strips them all when a Claude session did launch it: nothing tells its vars from a person’s', () => {
    const clean = sanitizeAgentEnv({ CLAUDECODE: '1', CLAUDE_CODE_SIMPLE: '1', CLAUDE_CODE_SOMETHING_NEW: '1', PATH: '/usr/bin' })
    expect(Object.keys(clean)).toEqual(['PATH'])
  })
})

describe('release without losing registration — detectorless kinds', () => {
  // "The registry survives release" is only true for kinds herdr's detector
  // re-registers (claude/codex/pi). A kind with NO detector — 'shell', any
  // unrecognized binary — is ERASED by the release: agent attach resolves
  // nothing, the client exits instantly, the card renders blank. Measured on
  // every shell terminal after a server restart.
  it('re-reports (keeping authority) when the release erased the registration', () => {
    const runner = fakeRunner({
      'pane list': PANE_LIST([{ pane_id: 'w1:pQ', label: 'cookrew_abc' }])
      // 'agent get' unscripted -> throws -> not resolvable after release.
    })
    new HerdrHostMultiplexer({ session: 'cookrewtest', configPath: '/c', runner, settleMs: 10 })
      .attachSpawn({ ...SPEC, command: '' })
    const reports = runner.calls.filter((c) => c.args[1] === 'report-agent')
    const releases = runner.calls.filter((c) => c.args[1] === 'release-agent')
    expect(releases.length).toBeGreaterThanOrEqual(1)
    // Two reports: the initial one, and the restore after the release erased it.
    expect(reports.length).toBeGreaterThanOrEqual(2)
    const last = runner.calls.filter((c) => ['report-agent', 'release-agent'].includes(c.args[1])).at(-1)
    expect(last?.args[1]).toBe('report-agent')
  })

  it('does NOT re-report when the registration survives (detector-backed kind)', () => {
    let resolvable = false
    const calls: Call[] = []
    const runner: CommandRunner & { calls: Call[] } = {
      calls,
      run: (file, args) => {
        calls.push({ file, args })
        const key = args.slice(0, 2).join(' ')
        if (key === 'pane list') return PANE_LIST([{ pane_id: 'w1:p1', label: 'cookrew_abc' }])
        if (key === 'agent get') {
          if (resolvable) return JSON.stringify({ result: { agent: { agent: 'claude' } } })
          throw new Error('agent_not_found')
        }
        throw new Error(`no scripted reply for ${key}`)
      },
      runQuiet: (file, args) => {
        calls.push({ file, args })
        // The detector re-registers a claude the moment authority is released.
        if (args[1] === 'report-agent' || args[1] === 'release-agent') resolvable = true
      },
      probe: (file, args) => {
        calls.push({ file, args })
        return true
      }
    }
    new HerdrHostMultiplexer({ session: 'cookrewtest', configPath: '/c', runner, settleMs: 10 })
      .attachSpawn(SPEC)
    const reports = calls.filter((c) => c.args[1] === 'report-agent')
    expect(reports.length).toBe(1)
  })
})

describe('the card binding — Cookrew names in herdr chrome', () => {
  const CARD = {
    terminalId: 'abc-123',
    title: 'reviewer',
    agent: 'claude',
    workspace: 'cookrew-dev',
    cwd: '/work/repo'
  }
  const SPEC_WITH_CARD: AttachSpec = { ...SPEC, card: CARD }
  /** A live, healthy pane wearing the session label (not a husk). */
  const LIVE_REPLIES = {
    'pane list': PANE_LIST([
      { pane_id: 'w1:p1', label: 'cookrew_abc', workspace_id: 'w1' }
    ]),
    'pane process-info': JSON.stringify({
      result: {
        process_info: {
          shell_pid: 7,
          foreground_processes: [{ argv0: 'claude', name: 'claude', pid: 7 }]
        }
      }
    }),
    '-o args=': 'claude --permission-mode bypassPermissions'
  }

  it('reports title, display-agent and identity tokens after a fresh boot', () => {
    const runner = fakeRunner({
      'pane list': PANE_LIST([{ pane_id: 'w1:p2', label: 'cookrew_other' }]),
      'pane split': JSON.stringify({ result: { pane: { pane_id: 'w1:p9' } } }),
      'pane process-info': LIVE_REPLIES['pane process-info'],
      '-o args=': LIVE_REPLIES['-o args=']
    })
    new HerdrHostMultiplexer({ session: 'cookrewtest', configPath: '/c', runner })
      .ensureSession(SPEC_WITH_CARD)
    const report = runner.calls.find((c) => c.args[1] === 'report-metadata')
    expect(report?.args).toEqual([
      'pane', 'report-metadata', 'w1:p9', '--source', 'cookrew',
      '--title', 'reviewer',
      '--display-agent', 'claude',
      '--token', 'cookrew_terminal=abc-123',
      '--token', 'cookrew_workspace=cookrew-dev',
      '--token', 'cookrew_cwd=/work/repo'
    ])
  })

  it('re-reports on reattach — herdr persists pane LAYOUT, not metadata', () => {
    // Same argument as the agent registration repair: a server restart keeps
    // the pane but drops reported metadata, so the binding rides every attach.
    const runner = fakeRunner(LIVE_REPLIES)
    new HerdrHostMultiplexer({ session: 'cookrewtest', configPath: '/c', runner })
      .ensureSession(SPEC_WITH_CARD)
    expect(runner.calls.some((c) => c.args[1] === 'report-metadata')).toBe(true)
    // ...but reattachment still boots nothing.
    expect(runner.calls.some((c) => c.args[1] === 'split')).toBe(false)
  })

  it('attaching names no agent — no extra fork on the main thread; the reconcile does it', () => {
    const runner = fakeRunner({ ...LIVE_REPLIES, 'agent rename': '{"result":{}}' })
    new HerdrHostMultiplexer({ session: 'cookrewtest', configPath: '/c', runner })
      .ensureSession(SPEC_WITH_CARD)
    expect(runner.calls.some((c) => c.args[0] === 'agent' && c.args[1] === 'rename')).toBe(false)
  })

  it('does NOT report when the spec carries no card — tmux/direct parity', () => {
    const runner = fakeRunner(LIVE_REPLIES)
    new HerdrHostMultiplexer({ session: 'cookrewtest', configPath: '/c', runner })
      .ensureSession(SPEC)
    expect(runner.calls.some((c) => c.args[1] === 'report-metadata')).toBe(false)
  })

  it('reportPaneCard no-ops when the pane is gone — display, never control flow', () => {
    const runner = fakeRunner({ 'pane list': PANE_LIST([]) })
    new HerdrHostMultiplexer({ session: 'cookrewtest', configPath: '/c', runner })
      .reportPaneCard('cookrew_abc', CARD)
    expect(runner.calls.some((c) => c.args[1] === 'report-metadata')).toBe(false)
  })

  /** The pane as `pane list` gives it back once CARD was reported on it. */
  const WORN = {
    pane_id: 'w1:p1',
    label: 'cookrew_abc',
    workspace_id: 'w1',
    title: 'reviewer',
    display_agent: 'claude',
    tokens: { cookrew_terminal: 'abc-123', cookrew_workspace: 'cookrew-dev', cookrew_cwd: '/work/repo' }
  }
  const reports = (runner: { calls: Call[] }): Call[] =>
    runner.calls.filter((c) => c.args[0] === 'pane' && c.args[1] === 'report-metadata')
  const titleOf = (call: Call): string => call.args[call.args.indexOf('--title') + 1]
  /** `count` cards of one fleet, and the panes wearing them. */
  const fleet = (count: number): { cards: (typeof CARD)[]; panes: (typeof WORN)[] } => {
    const cards = Array.from({ length: count }, (_, i) => ({ ...CARD, terminalId: `t${i}`, title: `agent ${i}`, agent: `agent ${i}` }))
    const panes = cards.map((card, i) => ({
      ...WORN,
      pane_id: `w1:p${i}`,
      label: `cookrew_t${i}`,
      title: card.title,
      display_agent: card.agent,
      tokens: { ...WORN.tokens, cookrew_terminal: card.terminalId }
    }))
    return { cards, panes }
  }

  it('tells nothing to a pane the listing shows wearing its card', () => {
    const runner = fakeRunner({ 'pane list': PANE_LIST([WORN]) })
    new HerdrHostMultiplexer({ session: 'cookrewtest', configPath: '/c', runner })
      .reportPaneCard('cookrew_abc', CARD)
    expect(reports(runner)).toHaveLength(0)
  })

  it.each([
    ['the title', { title: 'old name' }],
    ['the shown name', { display_agent: 'codex' }],
    ['the terminal token', { tokens: { ...WORN.tokens, cookrew_terminal: 'other' } }],
    ['the workspace token', { tokens: { ...WORN.tokens, cookrew_workspace: 'elsewhere' } }],
    ['the folder token', { tokens: { ...WORN.tokens, cookrew_cwd: '/work/other' } }],
    ['everything, as after the server was replaced', { title: null, display_agent: null, tokens: {} }]
  ])('tells a pane whose listing differs in %s', (_what, differs) => {
    const runner = fakeRunner({ 'pane list': PANE_LIST([{ ...WORN, ...differs }]) })
    new HerdrHostMultiplexer({ session: 'cookrewtest', configPath: '/c', runner })
      .reportPaneCard('cookrew_abc', CARD)
    expect(reports(runner)).toHaveLength(1)
    expect(titleOf(reports(runner)[0])).toBe('reviewer')
  })

  it('wearsCard asks no title of a card that has none, and reads no tokens out of a wrong shape', () => {
    expect(wearsCard(WORN, CARD)).toBe(true)
    expect(wearsCard({ ...WORN, title: 'whatever the shell set' }, { ...CARD, title: '' })).toBe(true)
    expect(wearsCard({ ...WORN, title: 'whatever the shell set' }, CARD)).toBe(false)
    expect(wearsCard({ ...WORN, tokens: null }, CARD)).toBe(false)
    expect(wearsCard({ pane_id: 'w1:p1', label: 'cookrew_abc' }, CARD)).toBe(false)
    expect(wearsCard({ ...WORN, tokens: 'cookrew_terminal=abc-123' as unknown as Record<string, unknown> }, CARD)).toBe(false)
  })

  it('a sweep over a fleet that wears its cards costs the one listing and no report', () => {
    const { cards, panes } = fleet(57)
    const runner = fakeRunner({ 'pane list': PANE_LIST(panes) })
    const backend = new HerdrHostMultiplexer({ session: 'cookrewtest', configPath: '/c', runner })
    backend.beginAttachBatch()
    const afterListing = runner.calls.length
    cards.forEach((card, i) => backend.reportPaneCard(`cookrew_t${i}`, card))
    backend.endAttachBatch()
    expect(runner.calls).toHaveLength(afterListing)
  })

  it('a sweep tells only the panes that do not wear their cards', () => {
    const { cards, panes } = fleet(57)
    const lost = new Set([5, 20, 41])
    const listed = panes.map((pane, i) => (lost.has(i) ? { ...pane, title: null, display_agent: null, tokens: {} } : pane))
    const runner = fakeRunner({ 'pane list': PANE_LIST(listed) })
    const backend = new HerdrHostMultiplexer({ session: 'cookrewtest', configPath: '/c', runner })
    backend.beginAttachBatch()
    cards.forEach((card, i) => backend.reportPaneCard(`cookrew_t${i}`, card))
    backend.endAttachBatch()
    expect(reports(runner).map((call) => call.args[2])).toEqual(['w1:p5', 'w1:p20', 'w1:p41'])
  })

  it('what a sweep told a pane is what the pane wears for the rest of the sweep', () => {
    const runner = fakeRunner({ 'pane list': PANE_LIST([WORN]) })
    const backend = new HerdrHostMultiplexer({ session: 'cookrewtest', configPath: '/c', runner })
    const renamed = { ...CARD, title: 'auditor' }
    backend.beginAttachBatch()
    backend.reportPaneCard('cookrew_abc', renamed)
    backend.reportPaneCard('cookrew_abc', renamed)
    // The listing's first words are no longer what herdr holds: the old card is told again.
    backend.reportPaneCard('cookrew_abc', CARD)
    backend.endAttachBatch()
    expect(reports(runner).map(titleOf)).toEqual(['auditor', 'reviewer'])
  })

  it('reattaching a pane that wears its card reports no card', () => {
    const runner = fakeRunner({ ...LIVE_REPLIES, 'pane list': PANE_LIST([WORN]) })
    new HerdrHostMultiplexer({ session: 'cookrewtest', configPath: '/c', runner })
      .ensureSession(SPEC_WITH_CARD)
    expect(reports(runner)).toHaveLength(0)
    expect(runner.calls.some((c) => c.args[1] === 'split')).toBe(false)
  })
})

describe('reportWorkspace — the herdr workspace is told beside the main thread', () => {
  const WORDS = { label: 'cookrew-dev', tokens: { cookrew_workspace: 'ws-1' } }
  const ONE_PANE = PANE_LIST([{ pane_id: 'w1:p1', label: 'cookrew_abc', workspace_id: 'w1' }])
  const WORKSPACES = (label: string): string =>
    JSON.stringify({ result: { workspaces: [{ workspace_id: 'w1', label }] } })

  /**
   * herdr as the telling meets it: `answers` says what each call prints (a
   * thrown error is a call herdr refused), `hold` keeps calls open until
   * `letGo`, and `most` is how many ran at one time.
   */
  function backend(answers: (args: string[]) => string, options: { hold?: boolean; installed?: boolean } = {}) {
    const recorded = fakeRunner({})
    const sync: CommandRunner & { calls: Call[] } = {
      ...recorded,
      probe: (file, args) => {
        recorded.calls.push({ file, args })
        return options.installed ?? true
      }
    }
    const asked: string[][] = []
    const held: Array<() => void> = []
    let running = 0
    let most = 0
    const asyncRunner: AsyncCliRunner = async (args) => {
      asked.push(args)
      running += 1
      most = Math.max(most, running)
      try {
        if (options.hold) await new Promise<void>((resolve) => held.push(resolve))
        return answers(args)
      } finally {
        running -= 1
      }
    }
    const mux = new HerdrHostMultiplexer({ session: 'cookrewtest', configPath: '/c', runner: sync, asyncRunner })
    const of = (noun: string, verb: string): string[][] => asked.filter((a) => a[0] === noun && a[1] === verb)
    /** Every call open now ends, and what follows from it has run. */
    const letGo = async (): Promise<void> => {
      for (const end of held.splice(0)) end()
      for (let turn = 0; turn < 20; turn += 1) await Promise.resolve()
    }
    return { mux, sync, asked, of, letGo, most: () => most }
  }

  const herdr = (label: string, refuse: string[] = []) => (args: string[]): string => {
    const call = args.slice(0, 2).join(' ')
    if (refuse.includes(call)) throw new Error(`herdr refused ${call}`)
    if (call === 'pane list') return ONE_PANE
    if (call === 'workspace list') return WORKSPACES(label)
    return '{"result":{}}'
  }

  const tokensTold = (asked: string[][]): string[] =>
    asked
      .filter((a) => a[0] === 'workspace' && a[1] === 'report-metadata')
      .map((a) => a[a.indexOf('--token') + 1])

  it('renames a stale label and reports the identity tokens, in that order', async () => {
    const { mux, asked } = backend(herdr('old-name'))
    await mux.reportWorkspace(WORDS)
    expect(asked).toEqual([
      ['pane', 'list'],
      ['workspace', 'list'],
      ['workspace', 'rename', 'w1', 'cookrew-dev'],
      ['workspace', 'report-metadata', 'w1', '--source', 'cookrew', '--token', 'cookrew_workspace=ws-1']
    ])
  })

  it('does NOT rename when the label already matches', async () => {
    const { mux, of } = backend(herdr('cookrew-dev'))
    await mux.reportWorkspace(WORDS)
    expect(of('workspace', 'rename')).toEqual([])
    // The tokens still re-report — they are not durable either.
    expect(of('workspace', 'report-metadata')).toHaveLength(1)
  })

  it('does not rename to an empty name, and reports nothing without tokens', async () => {
    const { mux, asked } = backend(herdr('old-name'))
    await mux.reportWorkspace({ label: '', tokens: {} })
    expect(asked).toEqual([['pane', 'list'], ['workspace', 'list']])
  })

  it('no-ops with no panes — nothing created the workspace yet', async () => {
    const { mux, asked } = backend((args) => (args.join(' ') === 'pane list' ? PANE_LIST([]) : '{"result":{}}'))
    await mux.reportWorkspace(WORDS)
    expect(asked).toEqual([['pane', 'list']])
  })

  it('asks herdr nothing on the main thread, and nothing at all in the turn that asked', async () => {
    const { mux, sync, asked } = backend(herdr('old-name'))
    // What the daemon's start has long done by the time it reports: herdr is there.
    expect(mux.available()).toBe(true)
    const before = sync.calls.length
    const told = mux.reportWorkspace(WORDS)
    expect(asked).toEqual([])
    await told
    expect(asked).toHaveLength(4)
    expect(sync.calls).toHaveLength(before)
  })

  it('asked again while it tells: the newest words after it, never the ones between, one herdr call at a time', async () => {
    const { mux, asked, letGo, most } = backend(herdr('cookrew-dev'), { hold: true })
    const words = (id: string) => ({ label: 'cookrew-dev', tokens: { cookrew_workspace: id } })
    const first = mux.reportWorkspace(words('ws-1'))
    await letGo()
    const second = mux.reportWorkspace(words('ws-2'))
    const third = mux.reportWorkspace(words('ws-3'))
    let over = false
    void Promise.all([first, second, third]).then(() => {
      over = true
    })
    for (let step = 0; step < 12 && !over; step += 1) await letGo()
    expect(over).toBe(true)
    expect(tokensTold(asked)).toEqual(['cookrew_workspace=ws-1', 'cookrew_workspace=ws-3'])
    expect(most()).toBe(1)
  })

  it.each([
    ['the pane listing', 'pane list', 0],
    ['the workspace listing', 'workspace list', 0],
    ['the report', 'workspace report-metadata', 1]
  ])('herdr refusing %s ends the telling without an error, and the next one is told', async (_what, call, reports) => {
    let refuse = [call]
    const { mux, asked, of } = backend((args) => herdr('cookrew-dev', refuse)(args))
    await expect(mux.reportWorkspace(WORDS)).resolves.toBeUndefined()
    expect(of('workspace', 'report-metadata')).toHaveLength(reports)
    // Nothing is told on what herdr did not say: no name is set from a listing that failed.
    expect(of('workspace', 'rename')).toEqual([])

    refuse = []
    await mux.reportWorkspace({ label: 'cookrew-dev', tokens: { cookrew_workspace: 'ws-2' } })
    expect(tokensTold(asked).at(-1)).toBe('cookrew_workspace=ws-2')
  })

  it('a rename herdr refused still reports the tokens', async () => {
    const { mux, of } = backend(herdr('old-name', ['workspace rename']))
    await mux.reportWorkspace(WORDS)
    expect(of('workspace', 'rename')).toHaveLength(1)
    expect(of('workspace', 'report-metadata')).toHaveLength(1)
  })

  it('a workspace listing that is not an answer renames nothing and still reports the tokens', async () => {
    const { mux, of } = backend((args) => (args.join(' ') === 'workspace list' ? 'not json' : herdr('old-name')(args)))
    await mux.reportWorkspace(WORDS)
    expect(of('workspace', 'rename')).toEqual([])
    expect(of('workspace', 'report-metadata')).toHaveLength(1)
  })

  it('starts nothing once the backend was shut down', async () => {
    const { mux, asked } = backend(herdr('old-name'))
    await mux.cancelAllHerdrOperations(50)
    await expect(mux.reportWorkspace(WORDS)).resolves.toBeUndefined()
    expect(asked).toEqual([])
  })

  it.each([
    ['the pane listing', [['pane', 'list']]],
    ['the workspace listing', [['pane', 'list'], ['workspace', 'list']]]
  ])('a shutdown while %s is open starts no further herdr call', async (_what, open) => {
    const { mux, asked, letGo } = backend(herdr('old-name'), { hold: true })
    const told = mux.reportWorkspace(WORDS)
    for (let step = 0; step < open.length; step += 1) await letGo()
    expect(asked).toEqual(open)
    const shut = mux.cancelAllHerdrOperations(50)
    // The call that was open answers all the same: what it says is not acted on.
    await letGo()
    await shut
    await expect(told).resolves.toBeUndefined()
    expect(asked).toEqual(open)
  })

  it('asks nothing where herdr is not installed', async () => {
    const { mux, asked } = backend(herdr('old-name'), { installed: false })
    await expect(mux.reportWorkspace(WORDS)).resolves.toBeUndefined()
    expect(asked).toEqual([])
  })
})

describe('renameTab — the tab follows a rename when the pane has it to itself', () => {
  const TAB = (tab: unknown): string => JSON.stringify({ id: 'cli:tab:get', result: { type: 'tab_info', tab } })
  const renames = (runner: { calls: Call[] }): Call[] =>
    runner.calls.filter((c) => c.args[0] === 'tab' && c.args[1] === 'rename')

  it('renames a tab that holds only this pane', () => {
    const runner = fakeRunner({
      'pane list': PANE_LIST([{ pane_id: 'w2:pA7', label: 'cookrew_abc', tab_id: 'w2:t33' }]),
      'tab get': TAB({ tab_id: 'w2:t33', label: 'Finch', pane_count: 1 })
    })
    new HerdrHostMultiplexer({ session: 'cookrewtest', configPath: '/c', runner }).renameTab('cookrew_abc', '顶栏模型切换')
    expect(renames(runner).map((c) => c.args)).toEqual([['tab', 'rename', 'w2:t33', '顶栏模型切换']])
  })

  it('leaves a shared tab alone — it names none of its panes', () => {
    const runner = fakeRunner({
      'pane list': PANE_LIST([{ pane_id: 'w2:p1', label: 'cookrew_abc', tab_id: 'w2:t1' }]),
      'tab get': TAB({ tab_id: 'w2:t1', label: 'Cookrew', pane_count: 4 })
    })
    new HerdrHostMultiplexer({ session: 'cookrewtest', configPath: '/c', runner }).renameTab('cookrew_abc', 'New')
    expect(renames(runner)).toEqual([])
  })

  it('does nothing when the label already matches, the pane is gone, or herdr answers garbage', () => {
    const same = fakeRunner({
      'pane list': PANE_LIST([{ pane_id: 'w2:p1', label: 'cookrew_abc', tab_id: 'w2:t1' }]),
      'tab get': TAB({ tab_id: 'w2:t1', label: 'New', pane_count: 1 })
    })
    new HerdrHostMultiplexer({ session: 'cookrewtest', configPath: '/c', runner: same }).renameTab('cookrew_abc', 'New')
    expect(renames(same)).toEqual([])

    const gone = fakeRunner({ 'pane list': PANE_LIST([]) })
    new HerdrHostMultiplexer({ session: 'cookrewtest', configPath: '/c', runner: gone }).renameTab('cookrew_abc', 'New')
    expect(renames(gone)).toEqual([])

    const garbage = fakeRunner({
      'pane list': PANE_LIST([{ pane_id: 'w2:p1', label: 'cookrew_abc', tab_id: 'w2:t1' }]),
      'tab get': 'not json'
    })
    expect(() =>
      new HerdrHostMultiplexer({ session: 'cookrewtest', configPath: '/c', runner: garbage }).renameTab('cookrew_abc', 'New')
    ).not.toThrow()
    expect(renames(garbage)).toEqual([])
  })
})

describe('nameAgent — herdr\'s own agent name follows the card', () => {
  const PANES = PANE_LIST([{ pane_id: 'w2:pA7', label: 'cookrew_abc' }])
  const AGENTS = (agents: unknown[]): string => JSON.stringify({ id: 'cli:agent:list', result: { agents } })
  const renames = (runner: { calls: Call[] }): string[][] =>
    runner.calls.filter((c) => c.args[0] === 'agent' && c.args[1] === 'rename').map((c) => c.args.slice(2))

  /** fakeRunner, but `agent rename` to a name in `taken` fails the way herdr does. */
  function herdrWith(taken: string[], agents: unknown[]): CommandRunner & { calls: Call[] } {
    const base = fakeRunner({ 'pane list': PANES, 'agent list': AGENTS(agents) })
    return {
      ...base,
      run: (file, args) => {
        if (args[0] === 'agent' && args[1] === 'rename') {
          base.calls.push({ file, args })
          if (taken.includes(args[3])) throw new Error('agent name already in use')
          return '{"result":{}}'
        }
        return base.run(file, args)
      }
    }
  }
  const named = (runner: CommandRunner, card: string): void =>
    new HerdrHostMultiplexer({ session: 'cookrewtest', configPath: '/c', runner }).nameAgent('cookrew_abc', card)

  it('names the pane\'s agent with the card\'s slug in one call', () => {
    const runner = herdrWith([], [])
    named(runner, 'Rename Anyone')
    expect(renames(runner)).toEqual([['w2:pA7', 'rename-anyone']])
    expect(runner.calls.some((c) => c.args[0] === 'agent' && c.args[1] === 'list')).toBe(false)
  })

  it('suffixes past a name another live agent wears', () => {
    const runner = herdrWith(['reviewer'], [
      { pane_id: 'w2:pB1', name: 'reviewer' },
      { pane_id: 'w2:pB2', name: 'reviewer-2' },
      { pane_id: 'w2:pA7', name: 'old-name' }
    ])
    named(runner, 'Reviewer')
    expect(renames(runner)).toEqual([['w2:pA7', 'reviewer'], ['w2:pA7', 'reviewer-3']])
  })

  it('tries the suffix it gave last time first, so a clash costs one call after the first', () => {
    const runner = herdrWith(['reviewer'], [{ pane_id: 'w2:pB1', name: 'reviewer' }])
    const mux = new HerdrHostMultiplexer({ session: 'cookrewtest', configPath: '/c', runner })
    mux.nameAgent('cookrew_abc', 'Reviewer')
    runner.calls.length = 0
    mux.nameAgent('cookrew_abc', 'Reviewer')
    expect(renames(runner)).toEqual([['w2:pA7', 'reviewer-2']])
    expect(runner.calls.some((c) => c.args[0] === 'agent' && c.args[1] === 'list')).toBe(false)
  })

  it('clears herdr\'s name when no name could be given, rather than keep the old one', () => {
    const runner = herdrWith(['reviewer', 'reviewer-2'], [{ pane_id: 'w2:pB1', name: 'reviewer' }])
    named(runner, 'Reviewer')
    expect(renames(runner)).toEqual([['w2:pA7', 'reviewer'], ['w2:pA7', 'reviewer-2'], ['w2:pA7', '--clear']])
  })

  it('followRename moves the tab and the agent name off one pane listing', () => {
    const base = herdrWith([], [])
    const runner = {
      ...base,
      run: (file: string, args: string[]) =>
        args[0] === 'tab' && args[1] === 'get'
          ? (base.calls.push({ file, args }), JSON.stringify({ result: { tab: { label: 'Old', pane_count: 1 } } }))
          : base.run(file, args)
    }
    const panes = PANE_LIST([{ pane_id: 'w2:pA7', label: 'cookrew_abc', tab_id: 'w2:t3' }])
    const listed = { ...runner, run: (file: string, args: string[]) => (args[0] === 'pane' && args[1] === 'list' ? (base.calls.push({ file, args }), panes) : runner.run(file, args)) }
    new HerdrHostMultiplexer({ session: 'cookrewtest', configPath: '/c', runner: listed }).followRename('cookrew_abc', 'Rename Anyone')
    expect(base.calls.filter((c) => c.args[0] === 'pane' && c.args[1] === 'list')).toHaveLength(1)
    expect(base.calls.some((c) => c.args.join(' ') === 'tab rename w2:t3 Rename Anyone')).toBe(true)
    expect(renames(base)).toEqual([['w2:pA7', 'rename-anyone']])
  })

  it('names a Chinese card in pinyin, and a card with nothing readable by its id', () => {
    const runner = herdrWith([], [])
    named(runner, '顶栏模型切换')
    new HerdrHostMultiplexer({ session: 'cookrewtest', configPath: '/c', runner }).nameAgent('cookrew_abc', '🦊', 'abc-123')
    expect(renames(runner)).toEqual([['w2:pA7', 'dinglanmoxingqiehuan'], ['w2:pA7', 'card-abc123']])
  })

  it('clears herdr\'s name when there is no name and no id, so it never keeps a stale one', () => {
    const runner = herdrWith([], [])
    named(runner, '🦊')
    expect(renames(runner)).toEqual([['w2:pA7', '--clear']])
  })

  it('does nothing when the pane is gone, and never throws on a broken herdr', () => {
    const gone = fakeRunner({ 'pane list': PANE_LIST([]) })
    named(gone, 'Reviewer')
    expect(renames(gone)).toEqual([])

    const broken = fakeRunner({ 'pane list': PANES, 'agent list': 'not json' })
    expect(() => named(broken, 'Reviewer')).not.toThrow()
  })
})

describe('reconcileAgentNames — names that dropped are put back, off the main thread', () => {
  const AGENT = (pane: string, title: string, name?: string): unknown => ({
    pane_id: pane, title, ...(name ? { name } : {}), tokens: { cookrew_terminal: `t-${pane}` }
  })
  function backend(agents: unknown[], refuse: string[] = []) {
    const sync = fakeRunner({})
    const asyncCalls: string[][] = []
    const asyncRunner: AsyncCliRunner = async (args) => {
      asyncCalls.push(args)
      if (args[0] === 'agent' && args[1] === 'list') return JSON.stringify({ result: { agents } })
      if (args[0] === 'agent' && args[1] === 'rename' && refuse.includes(args[3])) throw new Error('in use')
      return '{"result":{}}'
    }
    const mux = new HerdrHostMultiplexer({ session: 'cookrewtest', configPath: '/c', runner: sync, asyncRunner })
    const renames = (): string[][] => asyncCalls.filter((a) => a[0] === 'agent' && a[1] === 'rename').map((a) => a.slice(2))
    return { mux, sync, renames }
  }

  it('renames only the Cookrew panes whose name dropped, and nothing synchronously', async () => {
    const { mux, sync, renames } = backend([
      AGENT('w1:p1', 'Reviewer'),
      AGENT('w1:p2', 'Finch', 'finch'),
      AGENT('w1:p3', '顶栏模型切换'),
      { pane_id: 'w1:p9', name: 'outsider' }
    ])
    expect(await mux.reconcileAgentNames()).toBe(2)
    expect(renames()).toEqual([['w1:p1', 'reviewer'], ['w1:p3', 'dinglanmoxingqiehuan']])
    expect(sync.calls.filter((c) => c.args[0] === 'agent')).toEqual([])
  })

  it('keeps a suffix a pane already won, and suffixes past names that stay', async () => {
    const { mux, renames } = backend([
      AGENT('w1:p1', 'Reviewer', 'reviewer-2'),
      AGENT('w1:p2', 'Reviewer'),
      { pane_id: 'w1:p9', name: 'reviewer' }
    ])
    await mux.reconcileAgentNames()
    expect(renames()).toEqual([['w1:p2', 'reviewer-3']])
  })

  it('clears a name the card no longer reads as, and survives a broken listing', async () => {
    const { mux, renames } = backend([AGENT('w1:p1', '🦊', 'old-name')])
    await mux.reconcileAgentNames()
    expect(renames()).toEqual([['w1:p1', 'card-tw1p1']])

    const broken = new HerdrHostMultiplexer({
      session: 'cookrewtest', configPath: '/c', runner: fakeRunner({}),
      asyncRunner: async () => 'not json'
    })
    await expect(broken.reconcileAgentNames()).resolves.toBe(0)
  })

  it('puts a drifted tab label back to its card\'s name, async, on the same tick', async () => {
    const agents = [
      { ...(AGENT('w2:p19D', 'CI Speed', 'ci-speed') as object), tab_id: 'w2:tHZ' },
      { ...(AGENT('w2:p1B3', '修复', 'xiufu') as object), tab_id: 'w2:tJM' },
      { ...(AGENT('w2:p1A9', 'Cookrew_dev', 'cookrew-dev') as object), tab_id: 'w2:tJP' }
    ]
    const tabs = [
      { tab_id: 'w2:tHZ', label: 'Relay', pane_count: 1 },
      { tab_id: 'w2:tJM', label: 'Cookrew_dev', pane_count: 1 },
      { tab_id: 'w2:tJP', label: 'Cookrew_dev', pane_count: 1 }
    ]
    const asyncCalls: string[][] = []
    const sync = fakeRunner({})
    const mux = new HerdrHostMultiplexer({
      session: 'cookrewtest', configPath: '/c', runner: sync,
      asyncRunner: async (args) => {
        asyncCalls.push(args)
        if (args.join(' ') === 'agent list') return JSON.stringify({ result: { agents } })
        if (args.join(' ') === 'tab list') return JSON.stringify({ result: { tabs } })
        return '{"result":{}}'
      }
    })
    expect(await mux.reconcileAgentNames()).toBe(0)
    expect(asyncCalls.filter((a) => a[0] === 'tab' && a[1] === 'rename')).toEqual([
      ['tab', 'rename', 'w2:tHZ', 'CI Speed'],
      ['tab', 'rename', 'w2:tJM', '修复']
    ])
    expect(sync.calls.filter((c) => c.args[0] === 'tab')).toEqual([])
  })

  it('a broken tab listing costs the agent names nothing', async () => {
    const mux = new HerdrHostMultiplexer({
      session: 'cookrewtest', configPath: '/c', runner: fakeRunner({}),
      asyncRunner: async (args) => {
        if (args.join(' ') === 'agent list') return JSON.stringify({ result: { agents: [AGENT('w1:p1', 'Reviewer')] } })
        if (args.join(' ') === 'tab list') throw new Error('herdr gone')
        return '{"result":{}}'
      }
    })
    expect(await mux.reconcileAgentNames()).toBe(1)
  })
})
