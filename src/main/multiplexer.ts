// The terminal multiplexer Cookrew runs agents inside, as an interface.
//
// WHY A SEAM
// ----------
// Cookrew had twelve tmux invocations spread across pty.ts and board-index.ts,
// each encoding the contract as a format string at the call site. That is a
// liability on its own: a tmux behaviour change is discovered at runtime, in
// production, by a scraper returning something unexpected.
//
// This interface names the twelve things Cookrew actually needs. It is
// deliberately NOT "everything tmux can do" — it is the smallest surface that
// keeps today's features working, which is also the smallest surface a
// replacement has to satisfy.
//
// The capability shape mirrors harness.ts (`turns: 'file' | 'scrape'`): call
// sites ask what a multiplexer CAN do rather than branching on which one it
// is, so a half-migrated configuration is supported rather than broken.

/**
 * Strip the spawning Claude Code session's own markers from an env that will
 * reach an AGENT.
 *
 * Cookrew (or its herdr server) is sometimes launched from inside a Claude
 * Code session — a dev shell, an orchestrator agent. That session's env
 * carries markers like CLAUDE_CODE_CHILD_SESSION, and a claude that inherits
 * them believes it is a nested child session and SWITCHES OFF its transcript
 * saving. Measured live: every pane's claude carried the marker, every
 * session file froze, and file-backed checkpoints stopped advancing — the
 * ledger silently gapped for hours.
 *
 * The leak path is parenthood, not the boot script: panes are children of the
 * multiplexer server, and the server inherited the launcher's env. So this is
 * applied wherever Cookrew hands an env to a server or a pane process.
 *
 * THE RULE FOR CLAUDE_CODE_*: CLAUDECODE is what says a Claude session launched
 * this app. If it did, every CLAUDE_CODE_ variable goes, since nothing tells that
 * session's from a person's, and a new marker must not be able to freeze the
 * transcripts. If it did not, they can only be the person's own settings
 * (CLAUDE_CODE_SIMPLE, the unknown-model guard), so they pass, less the markers
 * named below. Part C: stripping them all meant only a wrapper script could set one.
 */
const SESSION_MARKER = /^CLAUDE_CODE_(?:CHILD_SESSION|ENTRYPOINT|SSE_PORT|SESSION|EXECPATH)/

export function sanitizeAgentEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const clean: NodeJS.ProcessEnv = {}
  const insideClaude = env.CLAUDECODE !== undefined
  for (const [key, value] of Object.entries(env)) {
    if (key === 'CLAUDECODE' || key === 'CLAUDE_PID' || key === 'CLAUDE_EFFORT') continue
    if (key.startsWith('CLAUDE_CODE_') && (insideClaude || SESSION_MARKER.test(key))) continue
    clean[key] = value
  }
  return clean
}

/** What node-pty should spawn to create-or-reattach a session. */
export interface AttachSpawn {
  file: string
  args: string[]
  /**
   * Env the ATTACHING PROCESS itself needs, merged over the terminal's env.
   *
   * tmux never needed this — its target is in the argv (`-L cookrew`). herdr
   * selects its server via HERDR_SESSION in the environment, and an attach
   * spawned without it talks to the user's DEFAULT socket instead: the panes
   * are healthy on Cookrew's server, the attach fails instantly on the wrong
   * one, and every terminal renders blank. The backend that knows the env is
   * the one that returns the argv, so it rides along here.
   */
  env?: Record<string, string>
}

/** Everything needed to build that argv. */
export interface AttachSpec {
  sessionName: string
  /** The agent command; empty means an interactive login shell. */
  command: string
  shell: string
  terminalId: string
  socketPath: string
  cliDir: string
  /** PATH the pane should run with (a GUI-launched app inherits a stripped one). */
  path: string
  /**
   * Working directory for the pane.
   *
   * tmux and the direct backend never needed this in the spec: node-pty spawns
   * the attaching process and `cwd` is a spawn option, so the pane inherits it.
   * herdr's SERVER creates the pane, in its own process with its own cwd, so it
   * has to be told — otherwise every agent starts in the server's directory.
   */
  cwd: string
  /**
   * The Cookrew card behind this session, for backends that have somewhere
   * to SHOW it (herdr's pane/workspace chrome). Purely presentational —
   * control flow never reads it back, and backends with no UI of their own
   * (tmux, direct) ignore it entirely.
   */
  card?: PaneCardInfo
  /**
   * The card's ROUTE (route program): env the harness reads to reach the
   * Magpie gateway, and args appended to its command line. Both are set by
   * pty.ts from the route service at spawn, never for a served pane, and
   * each backend carries them the way it carries COOKREW_*: the boot script
   * (tmux, herdr), `--env` (herdr split) or the spawn options (direct).
   */
  env?: Record<string, string>
  args?: string[]
}

/**
 * What Cookrew knows about the card behind a session: its display name, its
 * role (falling back to the harness/preset), the workspace it belongs to
 * and where it works. The display-binding payload for reportPaneCard —
 * herdr renders it as pane title, display-agent and metadata tokens.
 */
export interface PaneCardInfo {
  /** The terminal node this session belongs to. */
  terminalId: string
  /** Card title — the node's display name. */
  title: string
  /**
   * The name herdr's agent panel shows (display_agent): the card's name, as
   * it is — Chinese included (owner, 2026-11-03: the name, no role).
   */
  agent: string
  /** Name of the Cookrew workspace the card lives in. */
  workspace: string
  /** The card's working directory. */
  cwd: string
}

/**
 * Pane scroll state, in ONE round-trip.
 *
 * - `scrollRow`: lines scrolled UP from the live bottom while browsing
 *   (0 = at the bottom but still in a browsing mode); null when live.
 * - `historySize`: lines that have scrolled into scrollback since the session
 *   started. This RISES with the session and survives Cookrew's reattaches,
 *   which is why checkpoint ordering uses it instead of the screen buffer —
 *   a TUI repaints in place, so screen-derived counts saturate at pane rows.
 */
export interface ScrollState {
  scrollRow: number | null
  historySize: number | null
}

/**
 * How the LIVE pane was actually launched. Both fields survive restarts,
 * because reattaching silently ignores the command we would pass today — so
 * this, not the node's stored command, is what the running agent obeys.
 */
export interface PaneLaunch {
  command: string
  startedAtMs: number | null
}

/**
 * Capabilities a multiplexer may not have. Call sites degrade instead of
 * branching on `id`, so adding a backend does not mean editing every caller.
 *
 * `copyModeSearch` is the one real asymmetry found so far: tmux can scroll a
 * pane to the last occurrence of a string (copy-mode search), which drives
 * checkpoint jumps. A backend without it must report false rather than
 * pretend, so the UI can hide the affordance instead of silently no-opping.
 */
export interface MultiplexerCapabilities {
  /**
   * Can node-pty attach to a session and get a TRANSPARENT byte stream — the
   * pane's own output, with nothing of the multiplexer's own UI in it?
   *
   * This is the hard requirement for hosting agents, and it is not a given.
   * Measured: `tmux attach` yields 2,090 bytes and echoes typed input back;
   * `herdr session attach` yields 97,553 bytes of TUI repaint for the same
   * pane and never echoes the input at all. A backend that cannot do this can
   * still serve READS (see the board probe) but must never host a terminal,
   * so the flag is declared rather than assumed.
   */
  attach: boolean
  copyModeSearch: boolean
  /**
   * Scrollback that the ATTACH CLIENT scrolls on mouse-wheel input.
   *
   * herdr has no copy-mode to command from outside, but its client requests
   * mouse tracking and scrolls the pane's server-side scrollback on wheel
   * events (measured: 3 lines per SGR wheel notch, deterministic; Escape
   * returns to live). A backend declaring this lets PtySession implement
   * checkpoint jumps by WRITING wheel events into the PTY it already owns —
   * the same user-visible behaviour tmux's copy-mode search delivers, through
   * the input channel instead of a control channel.
   */
  wheelScrollback: boolean
  /** Scrollback depth that rises monotonically — checkpoint ordering needs it. */
  monotonicHistory: boolean
  /**
   * Does an agent survive the app closing?
   *
   * This is Cookrew's headline behaviour, not a detail: tmux keeps the session
   * so reopening reattaches a still-running agent. A backend without it still
   * works — it is what Windows ships, since tmux does not exist there and
   * herdr cannot host a terminal — but "your agents die on quit" is something
   * the product has to be able to say out loud, so it is declared here rather
   * than re-derived from the backend's name at each call site.
   */
  persistsAcrossRestart: boolean
  /**
   * Does the backend KNOW when an agent is working, blocked or idle?
   *
   * When false, "has the agent finished?" has to be inferred from output
   * quiescence — silence for N ms — which reports a mid-turn pause as finished
   * and taxes every fast reply by N ms. When true, `waitUntilIdle` answers it
   * directly and the heuristic is not used at all.
   */
  agentLifecycle: boolean
}

export interface Multiplexer {
  readonly id: string
  readonly capabilities: MultiplexerCapabilities

  /** Is the backend installed and answering? Probed once at startup. */
  available(): boolean

  sessionExists(name: string): boolean
  /**
   * sessionExists for a caller that will act on "no": null when the backend
   * could not answer, where sessionExists reads a failed listing as an empty
   * one. Optional: a backend whose false is always a real no leaves it out.
   */
  sessionPresence?(name: string): boolean | null
  /**
   * Every live session name, for a caller that polls and acts on "gone". REJECTS
   * when the backend could not be read: an empty set is a real answer. Off the
   * main thread where the backend can do that.
   */
  liveSessions?(): Promise<ReadonlySet<string>>
  /** Session names this backend owns — never foreign ones. */
  listSessions(): string[]
  /**
   * Sessions a client of the backend itself has in front of a person (herdr's
   * focused pane). Optional: absent = the backend cannot say.
   */
  focusedSessions?(): string[]
  /** listSessions and focusedSessions together, off the main thread. Rejects when the backend could not be read. */
  sessionsInViewAsync?(): Promise<{ sessions: string[]; focused: string[] }>
  killSession(name: string): void
  /**
   * End a session without waiting for its process to go. From the call on, no
   * listing here offers it for attaching. Optional: absent = killSession.
   */
  closeSessionSoon?(name: string): void

  /**
   * Make sure the session exists and is running the agent, BEFORE attaching.
   *
   * tmux folds create-or-reattach into the attach itself (`new-session -A`),
   * so this is a no-op there — which is exactly why it was never a method.
   * herdr cannot: a pane must exist before anything can attach to it, and the
   * pane is created over the socket rather than by the attaching process.
   *
   * Idempotent by contract. Calling it for a session that already exists must
   * do NOTHING — in particular it must not re-run the agent command, because
   * reattaching a surviving agent is the behaviour this whole layer protects.
   */
  ensureSession(spec: AttachSpec): void

  /**
   * When ensureSession last typed this session's boot, in ms since the epoch:
   * into a pane it made, or into a husk the server restored. Null when it only
   * ever re-attached a running agent. A caller that saw the pane alive learns
   * from this that the agent behind it only just started and is not yet
   * taking input.
   * Optional: a backend that never boots into a surviving pane leaves it out.
   */
  lastBootAt?(name: string): number | null

  /**
   * Prepare an existing session for a fresh attach after its client dropped.
   *
   * Optional because tmux/direct attach failures are ordinary process exits.
   * A backend with a separate server can use this to re-check that server and
   * restore any runtime-only attachment metadata before a replacement client
   * is spawned. It must remain idempotent: the pane may still be healthy.
   */
  recoverAttach?(spec: AttachSpec): void

  attachSpawn(spec: AttachSpec): AttachSpawn

  /**
   * ensureSession (or, `recovering`, recoverAttach) and attachSpawn together,
   * BESIDE THE MAIN THREAD: resolves with what the attach client is spawned
   * with once the session is up. Optional: a backend whose ensureSession is
   * free (tmux, direct) leaves it out, and the caller attaches inline.
   *
   * Until it resolves nothing may be typed into the session, and the backend's
   * own delivery (promptAgent, submitAgent) waits for it too. Ending the
   * session meanwhile (killSession, closeSessionSoon) stops it and ends what it
   * made. It rejects where ensureSession would have thrown.
   */
  prepareAttach?(spec: AttachSpec, watch?: AttachWatch & { recovering?: boolean }): Promise<AttachSpawn>

  /** Optional scope for sharing a backend's global session snapshot. */
  beginAttachBatch?(): void
  endAttachBatch?(): void

  /** Full scrollback as text, or null when the session is gone. */
  capture(name: string): string | null

  /**
   * The inventory and a pane read OFF the main thread, for callers that run
   * on a timer (the board probe). Optional: only a backend with an async
   * runner can answer; the probe falls back to the synchronous reads above.
   * The herdr host has both; a listing it takes also refreshes the cached
   * admission inventory, so the read that follows resolves its pane.
   */
  listSessionsAsync?(): Promise<string[]>
  captureAsync?(name: string): Promise<string | null>

  /**
   * The same read, but reaching back `lines` rows into scrollback.
   *
   * `capture` is bounded — visible rows on tmux, a fixed recent window on
   * herdr — which is correct for a screen scraper and wrong for "did this
   * prompt ever arrive?": one long turn scrolls the echo away and the answer
   * flips to no. Optional because a backend with no out-of-process view of the
   * screen (direct) cannot do better than its `capture`, and callers must
   * degrade to that rather than assume depth they did not get.
   */
  captureDeep?(name: string, lines: number): string | null
  /**
   * The pane's recent history WITH its colours, wrapped at the pane width —
   * what a viewer needs to scroll locally (PtySession.seedFrame). Optional and
   * async: only a backend with an off-thread runner answers; null = no view.
   */
  historyAnsiAsync?(name: string, lines: number): Promise<string | null>
  scrollState(name: string): ScrollState
  /**
   * Bounded-STALE scroll state for the hot activity path, served without a
   * synchronous CLI fork. Optional: a backend whose scrollState is already
   * cheap (no per-call process spawn) has nothing to add and callers fall back
   * to scrollState. MUST NOT feed a checkpoint anchor — see scrollState.
   */
  scrollStateStale?(name: string): ScrollState
  /**
   * scrollState's exact reading, asked beside the main thread. Optional: a
   * backend whose scrollState holds nothing has no need of it.
   */
  scrollStateAsync?(name: string): Promise<ScrollState>
  panePid(name: string): number | null
  /**
   * The agent's pid when it is not the pane's own process (an agent the pane's
   * shell started rather than exec'd). Optional: without it, panePid is it.
   */
  paneAgentPid?(name: string): number | null
  /** paneAgentPid asked beside the main thread. Optional: without it, the caller waits for paneAgentPid. */
  paneAgentPidAsync?(name: string): Promise<number | null>
  paneLaunch(name: string): PaneLaunch | null

  /** Scroll the pane to the most recent occurrence of `text`. */
  jumpToText(name: string, text: string): void
  /** Return the pane to the live tail. */
  exitCopyMode(name: string): void

  /** Re-read backend configuration, if it has any. */
  reloadConfig(): void

  /**
   * Wait until the agent in this session stops working.
   *
   * ASYNC and optional, unlike everything else here. Async because the wait can
   * legitimately last minutes and a synchronous one would freeze the main
   * process; optional because only a backend with `agentLifecycle` can answer
   * it at all. Resolves false when the answer is unavailable, so callers fall
   * back to inferring it rather than failing.
   *
   * `signal` is the abort seam (Sol r9 P1): a retired terminal must be able
   * to cancel the blocking reply-wait — its CLI child, its timers — instead
   * of holding a stale session alive for the full caller timeout. Optional
   * and safely ignorable by a backend with nothing to kill; an
   * implementation that ignores it still typechecks (callers re-check their
   * terminal generation after the wait settles either way).
   */
  waitUntilIdle?(name: string, timeoutMs: number, signal?: AbortSignal): Promise<boolean>

  /**
   * Submit a prompt to the agent in this session and wait for it to finish.
   *
   * This is agent-to-agent communication as a MULTIPLEXER primitive — the
   * reason herdr was chosen over tmux. `cookrew ask` otherwise has to type
   * the prompt into the PTY (bracketed paste, tuned submit delays, the
   * swallowed-Enter hazard) and then GUESS at completion; a backend that
   * models agents does both natively, with its own submission handling and a
   * real lifecycle answer.
   *
   * Same contract as waitUntilIdle: async, optional, resolves false whenever
   * the backend cannot do it — callers keep the typed path as the fallback,
   * so a half-working protocol degrades instead of breaking the ask.
   *
   * `signal` is the abort seam (Sol r8 P1): a retired terminal or a dead
   * backend must be able to kill the blocking CLI child instead of leaving it
   * alive until the caller timeout. Optional and safely ignorable by a
   * backend that has nothing to kill.
   */
  promptAgent?(
    name: string,
    prompt: string,
    timeoutMs: number,
    signal?: AbortSignal
  ): Promise<'done' | 'submitted' | 'failed'>

  /**
   * Submit a prompt and return at SUBMISSION ACKNOWLEDGEMENT — promptAgent
   * without the turn-wait (Sol r8 P1). The producer lease guards only the
   * bytes-in-flight window; a backend that can acknowledge submission lets
   * the ask release the lease in milliseconds and run its reply-wait
   * (waitUntilIdle + quiescence) OUTSIDE it, so owner input is not refused
   * for the whole turn. herdr has the mode (`agent prompt` without `--wait`
   * — see herdr-agent-wait.submitViaHerdr); backends without it simply omit
   * this and callers keep the conservative full-turn hold.
   *
   * 'submitted' covers the ambiguous outcomes too (stall, timeout): the
   * prompt may be in the pane and re-sending double-submits — the same
   * do-not-retype contract promptAgent's 'submitted' carries.
   */
  submitAgent?(
    name: string,
    prompt: string,
    timeoutMs: number,
    signal?: AbortSignal
  ): Promise<'submitted' | 'failed'>

  /**
   * Tell the backend where this agent's session transcript lives.
   *
   * Cookrew's harness registry already resolves this path to build turn
   * history; handing it to the multiplexer lets the backend's own agent
   * detection use the transcript instead of guessing from the screen, and it
   * makes the binding visible to anything else attached to the same server.
   * Optional: only a backend that models agents has anywhere to put it.
   */
  reportAgentSession?(name: string, sessionPath: string): void

  /**
   * Bind a session to its Cookrew CARD in the backend's own UI, when it has
   * one — herdr shows the card's name as the pane title, its role as the
   * display-agent, and the workspace/cwd as metadata tokens. Display-only
   * and best effort: control flow never depends on it, and backends with
   * nowhere to show it (tmux, direct) do not implement it.
   */
  reportPaneCard?(name: string, card: PaneCardInfo): void

  /**
   * The session's tab wears its card's name after a rename, when the session
   * has the tab to itself (herdr; a tab is labelled once at creation and
   * otherwise keeps a name the card no longer has). Same display-only, best
   * effort contract as reportPaneCard.
   */
  renameTab?(name: string, label: string): void

  /**
   * The backend's own name for the session's agent follows the card's
   * (herdr: `agent rename`, a slug unique among live agents — pinyin for Chinese,
   * `card-<id>` when nothing is readable; cleared only with neither). Same display-only, best effort contract.
   */
  nameAgent?(name: string, cardName: string, cardId?: string): void

  /** renameTab and nameAgent together, off one lookup of the session (herdr). */
  followRename?(name: string, label: string, cardId?: string): void

  /**
   * Put back the backend's agent names that dropped (an agent restarted in
   * its pane), async and off the main thread; resolves how many it renamed.
   */
  reconcileAgentNames?(): Promise<number>

  /**
   * The workspace-level half of the binding: the backend's workspace wears
   * the ACTIVE Cookrew workspace's name, with tokens carrying the identity
   * (Cookrew's workspace id, primary dir). Same display-only, best-effort
   * contract as reportPaneCard, and told beside the main thread: it resolves
   * once the newest words asked for so far were told or given up, never rejects.
   */
  reportWorkspace?(info: { label: string; tokens: Record<string, string> }): Promise<void>
}

/**
 * Process execution, injected so a multiplexer is testable without the real
 * binary. Three shapes, because the call sites genuinely differ:
 *
 *   run      — need the output; throws when the command fails
 *   runQuiet — fire-and-forget; a failure is an expected outcome (e.g.
 *              cancelling copy-mode when the pane is not in copy-mode)
 *   probe    — only the exit status matters
 */
/** What prepareAttach tells its caller along the way, and asks it. */
export interface AttachWatch {
  /** Once, as soon as the backend knows: did the session exist before this attach (sessionExists, asked by the boot itself)? */
  found?: (existed: boolean) => void
  /** The card the pane is to wear, read when the boot gets to it: the card may have been renamed since the call. */
  card?: () => PaneCardInfo | undefined
}

export interface CommandRunner {
  run: (file: string, args: string[]) => string
  runQuiet: (file: string, args: string[]) => void
  probe: (file: string, args: string[]) => boolean
}

/**
 * THE STALL HAS A NAME.
 *
 * Every call through a CommandRunner forks a child and waits for it on the
 * main thread. On this machine at its usual load (60–90 on 10 cores) one such
 * fork can take seconds, and /api/health showed exactly that — loop maxima of
 * 1.7 s, 2.3 s and 4.3 s inside otherwise quiet minutes — without saying
 * which command. The observer below is told the LABEL of each call and how
 * long it held the thread, so the health page can.
 *
 * The label is the binary and the first two argument WORDS and nothing else:
 * `shell:herdr pane list`, `shell:tmux list-sessions`. A pane id, a path or
 * a session name never enters it — the label lands verbatim as a key in an
 * HTTP body, and the loop-health names are a closed set for that reason.
 */
export type ShellObserver = (label: `shell:${string}`, ms: number) => void

let shellObserver: ShellObserver | null = null

/** Install the one observer (loop-health's); null removes it. */
export function setShellObserver(observer: ShellObserver | null): void {
  shellObserver = observer
}

const WORD = /^[a-z][a-z0-9-]*$/

/** `shell:<file> <verb> <noun>` — words only; anything else is left out. */
export function shellLabel(file: string, args: readonly string[]): `shell:${string}` {
  const bin = file.split('/').pop() ?? file
  const words = args.slice(0, 2).filter((a) => WORD.test(a))
  return `shell:${[bin, ...words].join(' ')}`
}

/**
 * How a multiplexer was asked something BESIDE the main thread: over its
 * socket (`socket:herdr pane list`) or by a child process (`child:herdr pane
 * close`). The time is how long the answer took to come, not a thread held;
 * the count says which way the daemon's questions go.
 */
export type AnswerObserver = (label: `socket:${string}` | `child:${string}`, ms: number) => void

let answerObserver: AnswerObserver | null = null

/** Install the one observer (loop-health's); null removes it. */
export function setAnswerObserver(observer: AnswerObserver | null): void {
  answerObserver = observer
}

/** Report one answer that came beside the main thread. */
export function answeredBy(by: 'socket' | 'child', file: string, args: readonly string[], ms: number): void {
  if (answerObserver === null) return
  const words = shellLabel(file, args).slice('shell:'.length)
  answerObserver(by === 'socket' ? `socket:${words}` : `child:${words}`, ms)
}

/** A runner whose every call is reported to the shell observer, label and duration. */
export function observedRunner(runner: CommandRunner): CommandRunner {
  const timed = <T>(file: string, args: string[], run: () => T): T => {
    const observer = shellObserver
    if (observer === null) return run()
    const started = performance.now()
    try {
      return run()
    } finally {
      observer(shellLabel(file, args), performance.now() - started)
    }
  }
  return {
    run: (file, args) => timed(file, args, () => runner.run(file, args)),
    runQuiet: (file, args) => timed(file, args, () => runner.runQuiet(file, args)),
    probe: (file, args) => timed(file, args, () => runner.probe(file, args))
  }
}
