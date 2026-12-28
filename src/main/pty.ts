import { tscGateEnv } from './tsc-gate'
import { EventEmitter } from 'node:events'
import path from 'node:path'
import { cookrewHome } from './cookrew-home'
import { mkdirSync, copyFileSync, chmodSync, cpSync, existsSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import pty, { IPty } from 'node-pty'
import xtermHeadless from '@xterm/headless'
import { SerializeAddon } from '@xterm/addon-serialize'
import { createPaneSizes } from './pane-sizes'
import { clipToCells, cutAtScreen, dropReprintedMessages, dropReprints } from './seed-history'
import { sanitizeAgentEnv } from './multiplexer'
import { paneEnv } from './pane-env'
import type { AttachSpawn, AttachSpec, Multiplexer, PaneCardInfo } from './multiplexer'
import { StepsStopped } from './herdr-steps'
import { TmuxMultiplexer, sessionNameFor as tmuxSessionNameFor } from './tmux-multiplexer'
import { HerdrHostMultiplexer, HERDR_SESSION } from './herdr-host-multiplexer'
import { HERDR_CONF } from './herdr-conf'
import { HerdrStatusFeed, setStatusFeed, statusFeed } from './herdr-agent-status'
import { createStatusAsk } from './herdr-status-ask'
import { DirectMultiplexer } from './direct-multiplexer'
import { panePath } from './pane-path'
import { loginShell } from './login-shell'
import { ownerOf, publishedRuntimeDir, runtimeDirFor } from './runtime-dir'
import { planHost } from './host-claim'
import { confirmHerdrClaim, herdrSessionDir, processClaimDeps, releaseHerdrClaim, type ClaimDeps, type ClaimVerdict } from './herdr-session-claim'
import { reapOrphansOn } from './orphan-reap'
import { endPane, type PaneEnd } from './pane-end'
import { sharedListing, type Listing } from './pane-listing'
import { processFact } from './process-facts'
import { childJudge, terminalPid, type OwnChild } from './terminal-pid'
import { folderFailure } from './launch-check'
import { installPaneExitHook, paneExitConf } from './pane-exit'
import { harnessFor } from './harness'
import { confinedSpawn } from './session-sandbox'
import { cliCmdWrapper, cliWrapper, publishCliRuntime } from './cli-shim'
import { cliPipeName } from './cli-transport'
import { paneInputs } from './pane-input'
import { submitDelayMs } from './ask'
import { defaultProducerLease } from './producer-lease'
import { PtyOwnership } from './pty-scope'
import { defaultInputProvenance } from './input-provenance'
import { multiplexerPreference } from './launch-defaults'
import { windowsEnv, windowsPaneLaunch, windowsPanesOn } from './windows-panes'
import type { Terminal as HeadlessTerminalType } from '@xterm/headless'
import {
  decideReattach,
  freshReattachState,
  MAX_REATTACHES,
  type ReattachState
} from './herdr-attach-recovery'

const { Terminal: HeadlessTerminal } = xtermHeadless as unknown as {
  Terminal: typeof HeadlessTerminalType
}

/** Stable per-user dir; the socket pointer lives here for the PATH-installed CLI. */
const COOKREW_HOME = cookrewHome()
let sharedPaneSizes: ReturnType<typeof createPaneSizes> | null = null
/** The sizes panes last had, kept in ~/.cookrew (pane-sizes.ts). */
export const paneSizes = (): ReturnType<typeof createPaneSizes> => (sharedPaneSizes ??= createPaneSizes(path.join(COOKREW_HOME, 'pane-sizes.json')))

/**
 * Erase screen + scrollback + home the cursor. Every replay starts here so a
 * reattach REPLACES what the viewer was showing instead of appending under it.
 */
export const CLEAR_SCREEN = '\x1b[2J\x1b[3J\x1b[H'

/**
 * Build the replay frame for a mirror. Split out of PtySession so it can be
 * exercised against a real headless terminal without spawning a PTY — the
 * fidelity claim is the whole point of this change, so it needs a test that
 * actually round-trips a frame rather than one that mocks the answer.
 *
 * Scrollback is bounded to one screenful: the mirror keeps 5000 lines and a
 * phone on SSE should not receive a megabyte to render one screen.
 *
 * MODES travel with the frame, because serialize() captures only buffer
 * content. A viewer that joins mid-session never saw the pane's init
 * sequences — under tmux it always did (every attach spawned a fresh client
 * that re-emitted them), which is why this was never needed before. Without
 * the mouse-tracking replay the viewer's xterm never enters mouse mode, its
 * wheel/touch handling stays local against a one-screen buffer, and the LIVE
 * pane simply cannot be scrolled — the exact herdr-mode symptom reported.
 */
export function buildReplayFrame(screen: FramedScreen, serializer: Pick<SerializeAddon, 'serialize'>): string {
  return replayBody(screen, serializer) + modeReplay(screen.modes)
}

function replayBody(screen: FramedScreen, serializer: Pick<SerializeAddon, 'serialize'>): string {
  const frame = serializer.serialize({ scrollback: screen.rows })
  const at = frame.indexOf(TO_ALTERNATE)
  const body = at < 0 ? frame : frame.slice(0, at + TO_ALTERNATE.length) + alternateRows(frame.slice(at + TO_ALTERNATE.length), screen)
  return CLEAR_SCREEN + body
}

type FramedScreen = Pick<HeadlessTerminalType, 'rows' | 'cols' | 'modes' | 'buffer'>

/**
 * The alternate screen's rows as serialized, each kept to its own line. A pane
 * made narrower leaves its rows there as long as they were (xterm reflows only
 * the normal screen), and serialize() writes them whole: on a viewer that wraps,
 * every row ran over onto the next, so a shell opened on a phone after a desk
 * read double-spaced, and the deltas after it landed among the pieces. Wrapping
 * is off while they are painted, then as the pane has it; and the cursor goes
 * where it is by name, since serialize() counts it from the end of a row.
 */
function alternateRows(rows: string, screen: FramedScreen): string {
  const { cursorX, cursorY } = screen.buffer.active
  return `${NO_WRAP}${rows}${screen.modes.wraparoundMode ? WRAP : ''}\x1b[${cursorY + 1};${Math.min(cursorX, screen.cols - 1) + 1}H`
}

/** DECSET replay for the modes a mid-session viewer must adopt. */
export function modeReplay(modes: HeadlessTerminalType['modes']): string {
  let out = ''
  const tracking: Record<string, string> = {
    x10: '\x1b[?9h',
    vt200: '\x1b[?1000h',
    drag: '\x1b[?1002h',
    any: '\x1b[?1003h'
  }
  if (modes.mouseTrackingMode !== 'none') {
    // SGR encoding rides along: it is what herdr negotiates, and the widths
    // of a modern pane overflow the legacy X10 byte encoding anyway.
    out += tracking[modes.mouseTrackingMode] + '\x1b[?1006h'
  }
  if (modes.bracketedPasteMode) out += '\x1b[?2004h'
  // Arrow keys: a TUI in application-cursor mode expects SS3 arrows; a viewer
  // that missed the init would send CSI arrows and the agent would see junk.
  if (modes.applicationCursorKeysMode) out += '\x1b[?1h'
  return out
}

/** The marker a seeded frame ends with, so the viewer knows its history has landed (OSC, ignored by any terminal that does not ask). */
export const SEED_OSC = 777
/** Ends a seeded frame: the nonce it answers and the width it was built at, so a viewer at another width can refuse it (live-scroll.ts). */
export const seedMarker = (nonce: string, cols?: number): string =>
  `\x1b]${SEED_OSC};cookrew-seed;${nonce}${cols === undefined ? '' : `;${cols}`}\x07`
/** The most history one seed may carry. */
export const SEED_MAX_LINES = 2000

/**
 * A replay frame with the pane's history ABOVE the screen, in the viewer's
 * scrollback — so the viewer scrolls it locally, at once, instead of asking
 * the pane to scroll and waiting ~60–230 ms for the repaint per wheel tick
 * (measured 2026-10-31; the owner: "live is not as smooth as chat").
 *
 * herdr repaints its screen in place, so nothing a viewer is sent ever
 * scrolls into its own scrollback; the history has to be fetched from the
 * pane (`historyAnsiAsync`) and laid in: the lines above the screen, pushed
 * up by one screen of newlines, then the screen cleared (ED 2 does not touch
 * scrollback) and painted exactly as replayFrame paints it, modes and all.
 * The last screenful of the history IS the screen, so it is dropped rather
 * than shown twice. Ends with the seed marker.
 *
 * herdr's client draws on the ALTERNATE screen, which keeps no scrollback;
 * a seed that switched the viewer there would bury its own history (measured
 * live: the history landed, the viewer sat on the alternate screen, and the
 * wheel had nothing to scroll). So the screen is painted on the NORMAL
 * screen, under the history, and the viewer stays there; herdr's later
 * deltas are absolute addresses and draw the same cells on either screen.
 */
export function buildSeededFrame(
  screen: FramedScreen,
  serializer: Pick<SerializeAddon, 'serialize'>,
  history: string,
  nonce: string,
  /** The screen's rows as text: where it begins in the history (seed-history.ts · cutAtScreen). */
  screenText: readonly string[] = []
): string {
  const lines = history.replace(/(\r?\n)+$/, '').split(/\r?\n/)
  // What the screen already shows is cut off by its own words, and a run
  // that a resize reprinted is kept once — the later copy (seed-history.ts).
  // A copy a redraw left garbled is caught by its messages' heads (dropReprintedMessages).
  const above = dropReprintedMessages(dropReprints(cutAtScreen(lines, screenText, screen.rows), screenText), screenText).map((line) =>
    clipToCells(line, screen.cols)
  )
  // A row printed before a resize can be wider than the screen: a border or
  // padding past the edge is cut (clipToCells); real text wraps, whole.
  const body =
    above.length === 0
      ? replayBody(screen, serializer)
      : LEAVE_ALTERNATE + CLEAR_SCREEN + WRAP + above.join('\x1b[0m\r\n') + '\x1b[0m' + '\r\n'.repeat(screen.rows) + '\x1b[H\x1b[2J' + screenOnNormal(screen, serializer)
  return body + modeReplay(screen.modes) + seedMarker(nonce, screen.cols)
}

/**
 * The viewer is usually ON the alternate screen already — every plain replay
 * and herdr's own start put it there — and nothing else in a seed would take
 * it off: the history would be written into a screen that cannot keep it.
 */
/** After a widen: how long the pane holds its new width before the dip, so the agent sees it first (resize). */
export const WIDEN_SETTLE_MS = 250
/** How long a dip one column narrower holds: long enough for the agent to redraw at it. */
export const DIP_MS = 400

const LEAVE_ALTERNATE = '\x1b[?1049l'
const WRAP = '\x1b[?7h'
const NO_WRAP = '\x1b[?7l'

/** What serialize() puts after the switch when the alternate screen is active. */
const TO_ALTERNATE = '\x1b[?1049h\x1b[H'

/** The screen as the viewer should see it, drawn on the normal screen: the alternate screen's content when that is the one showing. */
function screenOnNormal(screen: FramedScreen, serializer: Pick<SerializeAddon, 'serialize'>): string {
  const frame = serializer.serialize({ scrollback: 0 })
  const at = frame.indexOf(TO_ALTERNATE)
  return at < 0 ? frame : alternateRows(frame.slice(at + TO_ALTERNATE.length), screen)
}

/**
 * The process-wide multiplexer. Set once by PtyManager (which owns the config
 * file the backend needs); module-level helpers below use it so the session
 * reaper keeps working without threading an instance through every call.
 */
let activeMux: Multiplexer | null = null

/**
 * The one backend a SERVED terminal may use. Under a host multiplexer the
 * agent process lives in the host's SERVER with the owner's environment —
 * outside both the env scrub and the Seatbelt profile this spawn applies, and
 * (observed live under herdr) the attach client cannot even resolve the
 * server's socket from the scrubbed HOME. The direct backend makes the pty
 * child THE agent process, so the confinement lands on the process it was
 * written for. Served sessions do not outlive the app; neither does this.
 */
const servedMux = new DirectMultiplexer()

/**
 * Every constructed backend, host or not. The migration check needs to ask
 * the NON-host backends whether they still hold a live session — the fork
 * that produced two populations of the same agents happened precisely because
 * each backend only ever looked at its own namespace.
 */
let allBackends: Multiplexer[] = []

export function setMultiplexer(mux: Multiplexer): void {
  activeMux = mux
}

export function setBackends(backends: Multiplexer[]): void {
  allBackends = backends
}

/** The active backend, or null before PtyManager has constructed one. */
export function multiplexer(): Multiplexer | null {
  return activeMux
}

/** tmux session name for a terminal id (names can't contain '.' or ':'). */
export function sessionNameFor(terminalId: string): string {
  return tmuxSessionNameFor(terminalId)
}

/** Session names that belong to no terminal node — see orphan-reap.ts. */
export { orphanSessionNames } from './orphan-reap'

/** How long one pane listing answers every close waiting on it. */
const LISTING_FRESH_MS = 120

const listings = new WeakMap<Multiplexer, Listing>()

/** The session as endPane reads it: null when the backend could not say. */
async function presenceOf(mux: Multiplexer, name: string): Promise<boolean | null> {
  if (!mux.liveSessions) return mux.sessionExists(name)
  const listing = listings.get(mux) ?? sharedListing(() => (mux.liveSessions as () => Promise<ReadonlySet<string>>)(), LISTING_FRESH_MS)
  listings.set(mux, listing)
  try {
    return (await listing()).has(name)
  } catch {
    return null
  }
}

/** Does this pid still answer? One we may not signal is one that exists. */
function pidTaken(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/**
 * A process that outlived its pane and every signal, by terminal. The pane can no
 * longer name it, so without this the next close would find nothing to end and
 * say so. `started` keeps a later retry off whoever holds that pid by then.
 */
const survivors = new Map<string, { pid: number; started: string | null; child?: OwnChild }>()

/** Kill a cookrew tmux session by NAME (best effort) — no live PTY needed. */
function killTmuxSessionByName(name: string): void {
  activeMux?.killSession(name)
}


/** One physical mirror row, as the wheel-jump planner needs it. */
export interface BufferRow {
  text: string
  /** True when this row is the continuation of the previous logical line. */
  wrapped: boolean
}

/**
 * herdr wheel granularity: SGR wheel events scroll 3 lines per notch (herdr's
 * mouse_scroll_lines default — measured: 5 notches moved offset_from_bottom by
 * exactly 15).
 */
const WHEEL_LINES = 3
/** SGR mouse: button 64 = wheel up, at an arbitrary in-pane cell. */
const WHEEL_UP = '\x1b[<64;10;10M'

/**
 * How many wheel notches scroll the LAST occurrence of `needle` into view.
 *
 * Wrapped rows are joined into logical lines before matching — a long prompt
 * spans physical rows, and matching row-by-row would never find it. The jump
 * lands the match at (or up to WHEEL_LINES-1 rows below) the top of the
 * viewport. Null when the text is absent or blank; 0 when it is already on
 * the live screen.
 */
export function planWheelJump(rows: BufferRow[], viewportRows: number, text: string): number | null {
  const needle = text.trim()
  if (needle.length === 0) return null

  let matchRow: number | null = null
  let logicalStart = 0
  let logical = ''
  for (let i = 0; i < rows.length; i += 1) {
    if (!rows[i].wrapped && logical.length > 0) {
      if (logical.includes(needle)) matchRow = logicalStart
      logicalStart = i
      logical = ''
    }
    logical += rows[i].text
  }
  if (logical.includes(needle)) matchRow = logicalStart
  if (matchRow === null) return null

  // Rows between the match and the bottom of the buffer, minus one viewport:
  // scrolling that far up puts the match at the top row.
  const target = Math.max(0, rows.length - matchRow - viewportRows)
  return Math.ceil(target / WHEEL_LINES)
}

/**
 * ONE live process per terminal, across ALL multiplexers — enforced, not
 * guarded.
 *
 * Switching hosts (tmux <-> herdr) used to FORK the agent population: each
 * backend booted its own copy under the same session name, both wrote the
 * same conversation, and the rail froze on whichever binding lost. The fix
 * follows from what each layer actually stores: a multiplexer hosts only a
 * PROCESS; the conversation lives in the harness session file. So a process
 * found in a non-host backend is killed there and resumed here — a
 * migration, because `--resume` rebuilds it from the source of truth.
 *
 * The one honest exception: a harness with `turns: 'scrape'` has no session
 * file, so for it the conversation IS the process. Killing it would destroy
 * real state, so it stays where it lives and the skip is said out loud.
 * Plain shells (no harness) are also left: they hold unresumable state
 * (jobs, history) and are not agents.
 *
 * Returns what happened so the decision is testable and loggable.
 */
export function migrateForeignSession(
  spec: { sessionName: string; command: string },
  host: Multiplexer,
  others: Multiplexer[],
  turnsFor: (command: string) => 'file' | 'scrape' | null,
  waitMs = 3000
): 'none' | 'migrated' | 'left-unresumable' {
  const holder = others.find(
    (backend) => backend !== host && backend.available() && backend.sessionExists(spec.sessionName)
  )
  if (!holder) return 'none'

  if (turnsFor(spec.command) !== 'file') {
    console.error(
      `terminal ${spec.sessionName} is alive under '${holder.id}' but cannot be resumed ` +
        `(no session file) — leaving it there; the '${host.id}' host will run a separate instance`
    )
    return 'left-unresumable'
  }

  holder.killSession(spec.sessionName)
  // The kill is asynchronous on the other side; booting here while the old
  // process still holds the session file's tail invites interleaved writes.
  const deadline = Date.now() + waitMs
  while (Date.now() < deadline && holder.sessionExists(spec.sessionName)) {
    // Each probe is a process spawn — self-throttling.
  }
  console.error(
    `terminal ${spec.sessionName}: migrated from '${holder.id}' to '${host.id}' ` +
      '(process killed there, conversation resumes here from its session file)'
  )
  return 'migrated'
}

/**
 * Verdict for one owner write at a possibly-armed terminal (Sol r4 P0-1).
 * 'preempt-failed' means the armed dispatch's interrupt row could NOT commit
 * durably (ledger down, intent parked fail-closed) — the owner's bytes are
 * REFUSED rather than delivered, because delivering them would open a second
 * producer's turn beside a reservation that is still live.
 * 'refused' (Sol r6 P0-1) means a dispatch DELIVERY holds the terminal's
 * producer lease right now — its paste may be sitting half-ingested in the
 * shared input box — and non-preempting owner bytes must not enter a buffer
 * containing a partial dispatch delivery. Anything but 'allow' drops the
 * bytes before they reach the child.
 */
export type OwnerInputVerdict = 'allow' | 'preempt-failed' | 'refused'

export interface PtySessionOptions {
  terminalId: string
  command: string
  cwd: string
  cols?: number
  rows?: number
  socketPath: string
  cliDir: string
  /** Path to the cookrew tmux config; when set (and tmux exists), sessions run in tmux. */
  tmuxConf?: string
  /**
   * The Cookrew card behind this terminal, for backends that bind display
   * metadata into their own UI (herdr's pane title/tokens). Ignored by
   * backends with no UI of their own.
   */
  card?: PaneCardInfo
  /**
   * Present ONLY for a served session's terminal (R30). `env` REPLACES the
   * inherited owner environment — the scrub, so the pane holds no owner secret
   * it was not lent — and `profilePath` is the Seatbelt profile the spawn is
   * wrapped under. Absent for the owner's own terminals, which spawn exactly as
   * before, so this option cannot change any existing behaviour.
   *
   * NOTE (per-backend correctness, app-verified): wrapping the attach argv here
   * confines the created process for the direct backend and tmux's own
   * `new-session`; herdr's pane is created by its server (`ensureSession`), so
   * the wrap for herdr belongs there. This applies the env everywhere and the
   * profile at the attach — correct for direct/tmux, and the herdr wrap point is
   * the one remaining integration.
   */
  served?: { env: Record<string, string>; profilePath: string }
  /**
   * The card's route (route program): what the harness is handed to reach
   * the Magpie gateway. Ignored outright for a served session — a stranger's
   * seat never runs on the owner's gateway (design D3) — so an option set by
   * mistake cannot leak it.
   */
  route?: { env: Record<string, string>; args: string[] }
}

/** The CLI's names on a pane's PATH: the full one and its short alias. */
const CLI_NAMES = ['cookrew', 'crew'] as const
/** Cookrew's ACP host (cli/cookrew-acp.mjs) and the name panes run it by. */
const HOST_SCRIPT = 'cookrew-acp.mjs'
const HOST_LIB = 'host'
const HOST_NAME = 'cookrew-acp'
/** The person as an MCP server (cli/cookrew-mcp.mjs), which `cookrew mcp` imports from beside the CLI. */
const MCP_SCRIPT = 'cookrew-mcp.mjs'

/**
 * One PTY per terminal node. A headless xterm mirrors the screen so the
 * main process can answer `cookrew check` (current viewport text) and detect
 * quiescence for `cookrew ask` without involving the renderer.
 */
/**
 * What an owner pane carries beyond COOKREW_*: its route, and the tsc gate. A
 * served pane gets neither; its sandbox may not be able to read the gate, and
 * node treats a preload it cannot load as fatal.
 */
function ownerSpawnExtras(route: PtySessionOptions['route']): Pick<AttachSpec, 'env' | 'args'> {
  const env = { ...route?.env, ...tscGateEnv(process.env.NODE_OPTIONS) }
  return {
    ...(Object.keys(env).length > 0 ? { env } : {}),
    ...(route ? { args: route.args } : {})
  }
}

/**
 * COOKREW_BOOT_INLINE=1 brings every session up inline again, waiting for it on
 * the main thread as before 2026-12-25: the same steps either way
 * (herdr-steps.ts), so a boot that misbehaves beside the main thread is a flag
 * flip to tell apart, not a rebuild.
 */
const bootsInline = (): boolean => process.env.COOKREW_BOOT_INLINE === '1'

/** A dropped attach client being replaced in place: what it exited with, and which child it was. */
interface AttachRecovery {
  exit: { exitCode: number; tail: string }
  failed: IPty
}

/** A client that has drawn nothing by now has an empty pane to show, and hears. */
const CLIENT_HEARS_MS = 3_000

export class PtySession extends EventEmitter {
  readonly terminalId: string
  /** Harness launch command; submission policy may key on the proven adapter. */
  readonly command: string
  /**
   * Does this session ride the HOST multiplexer? A served session is pinned to
   * the direct backend (see servedMux), so host-native features — herdr's
   * native ask above all — must not be aimed at a pane the host does not hold.
   */
  readonly hostBacked: boolean
  /**
   * The attach client. Null while a backend brings the session up beside the
   * main thread (startAttach): the session is there for everyone who holds it,
   * and its pane is not yet.
   */
  private proc: IPty | null = null
  /** What was written for the pane before its attach client was up, in order. */
  private unsent: string[] = []
  /** The attach client takes keys (hear); and what waited for that is on its way in. */
  private hearing = false
  private letting = false
  /** Which attach this is: a later one (a recovery) makes an earlier answer stale. */
  private attachRun = 0
  /** Did the backend hold the session before the first attach? Null until it says. */
  private paneExisted: boolean | null = null
  private paneAsked: Array<(reattached: boolean) => void> = []
  /** Waiters of whenAttached. */
  private attachAsked: Array<(up: boolean) => void> = []
  private screen: HeadlessTerminalType
  /** Turns the mirror back into ANSI for replayFrame(); see it for why. */
  private serializer: SerializeAddon
  private lastOutputAt = 0
  /** Whether the screen has held words since the client now attached: a mirror begins empty. */
  private shown = false
  private disposed = false
  /** A widen's dip (resize): one column narrower, then back. */
  private widenTimer: ReturnType<typeof setTimeout> | null = null
  /** Backend/spec are retained so a dropped herdr client can reattach in place. */
  private readonly mux: Multiplexer
  private attachSpec: AttachSpec
  private readonly paneEnvironment: Record<string, string>
  private readonly served: boolean
  private readonly servedProfilePath: string | null
  /**
   * The card this session's pane wears, after a rename or a new role. An
   * in-place reattach replays the spec, so it must carry the card's CURRENT
   * name, not the one it was spawned with.
   */
  rebindCard(card: PaneCardInfo): void {
    this.attachSpec = { ...this.attachSpec, card }
  }

  /** The served fact, as the socket server's secret verbs read it. */
  get isServed(): boolean {
    return this.served
  }
  private readonly cwd: string
  /** Raw child output is synchronous; xterm's parsed mirror drains later. */
  private attachOutputTail = ''
  private reattachState: ReattachState = freshReattachState()
  private reattachTimer: NodeJS.Timeout | null = null

  readonly usesTmux: boolean
  /**
   * The multiplexer session this terminal lives in. Public because callers
   * that ask the backend about this terminal — `cookrew ask` waiting for the
   * agent to go idle — need to name it.
   */
  readonly sessionName: string

  /**
   * The local-producer guard (Sol r4 P0-1a), consulted BEFORE proc.write —
   * which is the only place a guard can actually stop a competing submission;
   * a hook that fires after delivery only changes bookkeeping. Wired by the
   * conductor to the tracker's preemption (TurnTracker.guardOwnerInput): when
   * the write would submit a NEW prompt into a terminal carrying an armed
   * dispatch, the guard preempts the dispatch synchronously-durably first.
   * 'preempt-failed' (the interrupt row could not commit) REFUSES the write,
   * fail-closed: the bytes never reach the child and no input event fires.
   * Null (unwired) allows everything — the plain write path of tests and
   * shells.
   */
  beforeOwnerInput: ((terminalId: string, data: string) => OwnerInputVerdict) | null = null
  /** The same for keys into a menu held up on the screen (TurnTracker.guardMenuKeys). */
  beforeMenuKeys: ((terminalId: string, data: string) => OwnerInputVerdict) | null = null

  /**
   * The most recent refused owner write, while the refusal is CURRENT (Sol
   * r8 P1 — desktop refusals were silent): cleared by the next allowed
   * write. write() returns the verdict per call, but the renderer's
   * fire-and-forget IPC discards returns — this is the pull-side record the
   * conductor exposes (PtyManager.lastRefusal → IPC) so the UI can explain a
   * dead keystroke after the fact. The refusal REASON lives with the state
   * that refused: TurnTracker.refusalReason names it from the lease.
   */
  private lastRefusalInfo: { verdict: Exclude<OwnerInputVerdict, 'allow'>; at: number } | null =
    null

  constructor(options: PtySessionOptions) {
    super()
    this.terminalId = options.terminalId
    this.command = options.command
    // On Windows under the MyGo app the pane's shell is PowerShell (windows-panes.ts).
    const shell = windowsPanesOn() ? windowsPaneLaunch().file : loginShell()
    const cols = options.cols ?? 100
    const rows = options.rows ?? 30
    // A served terminal is pinned to the direct backend — see servedMux.
    const mux = options.served ? servedMux : activeMux
    if (!mux) throw new Error('terminal multiplexer is not configured')
    this.mux = mux
    this.hostBacked = !options.served
    // Now a CAPABILITY question, not an identity one: "does my session
    // outlive the app?" rather than "am I tmux?". The direct backend answers
    // false and everything downstream degrades on that fact.
    this.usesTmux = mux?.capabilities.persistsAcrossRestart ?? false
    this.sessionName = sessionNameFor(options.terminalId)
    this.cwd = options.cwd
    this.served = options.served !== undefined
    this.servedProfilePath = options.served?.profilePath ?? null

    this.screen = new HeadlessTerminal({ cols, rows, scrollback: 5000, allowProposedApi: true })
    this.serializer = new SerializeAddon()
    this.screen.loadAddon(this.serializer)

    // A served session's env is the scrub (session-env.ts), never the owner's
    // process env, and it is NOT given the CLI control plane — see pane-env.ts,
    // where that boundary lives so a test can assert it. An ordinary terminal
    // keeps the exact prior behaviour (sanitizeAgentEnv turns off the agent's
    // transcript saving under a launcher session).
    this.paneEnvironment = paneEnv({
      terminalId: options.terminalId,
      socketPath: options.socketPath,
      cliDir: options.cliDir,
      ...(options.served ? { servedEnv: options.served.env } : {}),
      ownerEnv: { ...sanitizeAgentEnv(process.env), PATH: panePath() }
    })

    // One path for every backend. The direct backend returns a plain login
    // shell here, which is exactly what the old `else` branch spawned by hand.
    this.attachSpec = {
      sessionName: this.sessionName,
      command: options.command,
      shell,
      terminalId: options.terminalId,
      socketPath: options.socketPath,
      cliDir: options.cliDir,
      path: `${options.cliDir}${path.delimiter}${options.served ? (process.env.PATH ?? '') : panePath()}`,
      cwd: options.cwd,
      card: options.card,
      ...(options.served ? {} : ownerSpawnExtras(options.route))
    }
    // One live process per terminal across ALL backends: a copy of this
    // agent alive under a non-host multiplexer is killed there first and
    // resumed here — see migrateForeignSession. Without this, switching
    // hosts forked the whole agent population.
    migrateForeignSession(this.attachSpec, mux, allBackends, (c) => harnessFor(c)?.turns ?? null)
    this.startAttach(null)
  }

  /**
   * True when the backend already held this session and the attach rode it:
   * the boot command (and so the route env) was ignored and no process was
   * created. Read by the spawner to record only what a real create set.
   */
  reattached = false

  /** Spawn one attach client and bind it to this stable session object. */
  private startAttach(recovery: AttachRecovery | null): void {
    const recovering = recovery !== null
    const prepare = bootsInline() ? undefined : this.mux.prepareAttach
    if (prepare === undefined) {
      // Asked BEFORE the attach: `new-session -A` creates or reattaches in one
      // step and never says which, so the question is put to the backend first.
      this.reattached = this.mux.sessionExists(this.sessionName)
      this.paneKnown()
      // Idempotent, and a no-op for tmux (whose `new-session -A` does it inside
      // the attach). On recovery herdr also verifies the server and refreshes
      // runtime-only agent registration before resolving a new attach argv.
      if (recovering && this.mux.recoverAttach) this.mux.recoverAttach(this.attachSpec)
      else this.mux.ensureSession(this.attachSpec)
      this.openAttach(this.mux.attachSpawn(this.attachSpec), recovering)
      return
    }
    // THE BACKEND BRINGS THE SESSION UP BESIDE THE MAIN THREAD (herdr:
    // herdr-steps.ts). Making a pane, typing its boot line and watching it
    // take is dozens of child processes and the waits between them; done
    // inline it held the whole app for 0.65-1 s per cold agent, 14 s when a
    // slow shell ate the line. This session exists from now on (cards,
    // trackers and streams hold it), its attach client comes when the agent is
    // running or on its way, and what is written meanwhile waits in `unsent`:
    // nothing reaches the pane before its boot line, exactly as when every
    // writer waited behind the boot.
    const run = (this.attachRun += 1)
    const mine = (): boolean => !this.disposed && run === this.attachRun
    prepare
      .call(this.mux, this.attachSpec, {
        recovering,
        found: (existed) => {
          if (!mine()) return
          this.reattached = existed
          this.paneKnown()
        },
        card: () => this.attachSpec.card
      })
      .then((spawnSpec) => {
        if (mine()) this.openAttach(spawnSpec, recovering)
      })
      .catch((error: unknown) => {
        if (mine()) this.attachFailed(error, recovery)
      })
  }

  /** The backend's word on `reattached` is in: everyone who waited for it hears. */
  private paneKnown(): void {
    if (this.paneExisted !== null) return
    this.paneExisted = this.reattached
    for (const tell of this.paneAsked.splice(0)) tell(this.reattached)
  }

  /**
   * `reattached`, once the backend has said: at once when it has (every attach
   * made inline), else when a background boot gets to it, which is before it
   * types anything. Never, for a session that goes first.
   */
  whenPaneKnown(tell: (reattached: boolean) => void): void {
    if (this.paneExisted !== null) tell(this.paneExisted)
    else this.paneAsked.push(tell)
  }

  /** Is the attach client still on its way (a background boot)? Input written now is held for it. */
  get attaching(): boolean {
    return this.proc === null && !this.disposed && this.attachError === null
  }

  /**
   * True once the attach client is up, false when the session went or could
   * not be brought up. What judges a pane by its screen (ask.ts ·
   * waitForReady) waits for this first: an empty screen before the attach is
   * not a quiet one.
   */
  whenAttached(): Promise<boolean> {
    if (this.proc !== null) return Promise.resolve(true)
    if (this.disposed || this.attachError !== null) return Promise.resolve(false)
    return new Promise((resolve) => this.attachAsked.push(resolve))
  }

  private attachSettled(up: boolean): void {
    for (const tell of this.attachAsked.splice(0)) tell(up)
  }

  /**
   * Why the session could not be brought up, when a background boot failed;
   * null otherwise. Its 'exit' follows, and is a death, not a detach.
   */
  attachError: unknown = null

  private attachFailed(error: unknown, recovery: AttachRecovery | null): void {
    if (recovery) {
      console.error(`Terminal ${this.terminalId}: reattach attempt failed:`, error)
      // The original disconnect established that this recovery is safe to
      // retry. Preparation/spawn can fail before a child exists to emit the
      // next exit, so explicitly spend the next bounded attempt here.
      if (this.scheduleAttachRecovery(recovery.exit, recovery.failed)) return
      try {
        this.emit('exit', recovery.exit.exitCode)
      } catch (listenerError) {
        console.error('PTY final recovery exit handling failed:', listenerError)
      }
      return
    }
    // The app is closing and the backend stopped its boots: a detach, nothing failed.
    if (error instanceof StepsStopped) this.dispose()
    else this.attachError = error
    this.attachSettled(false)
    try {
      this.emit('exit', 1)
    } catch (listenerError) {
      console.error('PTY exit handling failed:', listenerError)
    }
    this.dispose()
  }

  /** Spawn the attach client the backend named and bind it to this session. */
  private openAttach(spawnSpec: AttachSpawn, recovering: boolean): void {
    const launch = this.servedProfilePath !== null
      ? confinedSpawn(this.servedProfilePath, spawnSpec.file, spawnSpec.args)
      : { file: spawnSpec.file, args: spawnSpec.args }
    const proc = pty.spawn(launch.file, launch.args, {
      name: 'xterm-256color',
      cols: this.screen.cols,
      rows: this.screen.rows,
      cwd: this.cwd,
      // The backend's own env last: it knows which server the attach must
      // talk to (herdr's HERDR_SESSION), and nothing else does. On Windows one
      // entry per name (windows-panes.ts · windowsEnv: Path and PATH are one).
      env: windowsPanesOn() ? windowsEnv({ ...this.paneEnvironment, ...spawnSpec.env }) : { ...this.paneEnvironment, ...spawnSpec.env }
    })
    this.proc = proc
    this.attachOutputTail = ''
    this.shown = false
    // What was written while the session came up goes in the order it was written, once the client hears it.
    this.hearing = false
    if (this.mux.prepareAttach === undefined) this.hear(proc)
    else setTimeout(() => this.hear(proc), CLIENT_HEARS_MS).unref?.()
    this.attachSettled(true)

    if (recovering) {
      // Remove the dead client's error from both mirrors before the new attach
      // paints. `replay`, not `data`, keeps this synthetic clear out of turn
      // activity while preserving every existing desktop/mobile subscriber.
      this.screen.write(CLEAR_SCREEN)
      this.emit('replay', CLEAR_SCREEN)
    }

    // A JS exception escaping these callbacks crosses back into node-pty's
    // NAPI thread-safe function, becomes a C++ exception and ABORTS the whole
    // app (SIGABRT) — nothing here may throw. Late chunks routinely arrive
    // after dispose() (node-pty drains its queue), when the headless screen
    // is already disposed and would throw on write.
    proc.onData((data) => {
      if (this.disposed || this.proc !== proc) return
      try {
        // Keep the raw tail because xterm parses writes asynchronously: the
        // process exit can arrive before viewportText contains its final error.
        this.attachOutputTail = (this.attachOutputTail + data).slice(-8192)
        this.lastOutputAt = Date.now()
        // Parsed later than this line: what reads the screen for its meaning
        // (a menu, main/turn-tracker.ts) waits for 'parsed', or it reads the last frame.
        this.screen.write(data, () => {
          if (!this.shown && this.viewportText() !== '') this.shown = true
          if (this.shown) this.hear(proc)
          this.emit('parsed')
        })
        this.emit('data', data)
      } catch (error) {
        console.error('PTY data handling failed:', error)
      }
    })
    proc.onExit(({ exitCode }) => {
      if (this.proc !== proc) return
      // node-pty's word on THIS child, from its own handle: what a direct
      // session's end is judged by (terminal-pid.ts · childJudge), never a pid.
      this.childHasExited = true
      try {
        if (!this.disposed && this.scheduleAttachRecovery({
          exitCode,
          tail: this.attachOutputTail
        }, proc)) {
          this.hearing = false // what is written meanwhile waits for the client that comes next
          return
        }

        // A SERVED agent dying is a paying caller's crew going silent, and it
        // used to happen in total silence: the direct backend has no exit
        // handling of its own, so "booted 2 terminal(s)" was the last word
        // and the ask failed minutes later with "no file-backed agent turn"
        // — a symptom three layers from the cause (2026-08-28). Name the
        // death, with the tail the agent printed on its way out.
        if (this.served && exitCode !== 0) {
          const tail = this.serializer
            .serialize({ scrollback: 0 })
            .split('\n')
            .filter((line: string) => line.trim().length > 0)
            .slice(-6)
            .join(' ⏎ ')
            .slice(0, 600)
          console.error(
            `served agent ${this.terminalId} exited ${exitCode}: ${tail}`
          )
        }
        this.emit('exit', exitCode)
      } catch (error) {
        console.error('PTY exit handling failed:', error)
      }
    })
  }

  /**
   * Schedule a bounded in-place herdr reattach. Keeping this PtySession object
   * is load-bearing: renderer streams, mobile SSE, turn tracking, input guards
   * and registry listeners are all subscribed to its EventEmitter identity.
   */
  private scheduleAttachRecovery(exit: { exitCode: number; tail: string }, failed: IPty): boolean {
    if (this.mux.id !== 'herdr') return false
    const decision = decideReattach(exit, this.reattachState, Date.now())
    if (!decision.reattach) return false

    this.reattachState = decision.state
    console.error(
      `Terminal ${this.terminalId}: herdr attach dropped — reattaching ` +
        `(attempt ${decision.attempt}/${MAX_REATTACHES}) in ${decision.delayMs}ms`
    )
    const timer = setTimeout(() => {
      if (this.reattachTimer === timer) this.reattachTimer = null
      if (this.disposed || this.proc !== failed) return
      try {
        this.startAttach({ exit, failed })
      } catch (error) {
        this.attachFailed(error, { exit, failed })
      }
    }, decision.delayMs)
    timer.unref?.()
    this.reattachTimer = timer
    return true
  }

  /** To the pane: now when its attach client takes keys, in order once it does when not. */
  private send(data: string): void {
    if (this.proc !== null && this.hearing) this.proc.write(data)
    else this.unsent.push(data)
  }

  /**
   * THE ATTACH CLIENT TAKES KEYS FROM HERE ON. herdr's is a program in a terminal of its own, and until it
   * has set that terminal up the terminal's line editing is on: a Ctrl-U or a backspace written then
   * edited an empty line and never reached the pane (8 of 8 lost, 2026-12-29; its first frame is 0.3 s
   * away). So the first frame it draws lets the keys through, in the order they were written, and an
   * Enter behind words keeps its distance from them, or the agent takes both for a paste.
   */
  private hear(proc: IPty): void {
    if (this.hearing || this.letting || this.proc !== proc || this.disposed) return
    this.letting = true
    let words = 0
    const next = (): void => {
      if (this.proc !== proc || this.disposed) {
        this.letting = false
        return
      }
      for (let data = this.unsent[0]; data !== undefined; data = this.unsent[0]) {
        if (words > 0 && /^[\r\n]+$/.test(data)) {
          const wait = submitDelayMs(words)
          words = 0
          setTimeout(next, wait).unref?.()
          return
        }
        this.unsent.shift()
        proc.write(data)
        words += data.length
      }
      this.letting = false
      this.hearing = true
    }
    next()
  }

  /**
   * THE KEYS GO TO THE PANE AND TO NOBODY ELSE, until the answer is called.
   *
   * `cookrew login` reads its password with echo off, which keeps it off the
   * screen, the scrollback and every transcript. It does nothing here: the
   * keys still pass through write(), which announces them to the turn tracker,
   * and in an agent's pane the password and Enter would open a turn with the
   * password as its prompt: stored, summarised, drawn on the card and sent to
   * the phone. So while this holds, nothing is announced and no input is
   * marked: the bytes are going to a prompt, not into the pane's input box.
   *
   * The owner's guard still runs, because it refuses keys and keeps nothing.
   * Whatever is not a keyboard is refused before it gets here (pane-input.ts),
   * which is also where the seal is held: by terminal id, so a session made
   * while one is on starts sealed.
   */
  sealInput(): () => void {
    return paneInputs.seal(this.terminalId)
  }

  private get inputSealed(): boolean {
    return paneInputs.sealed(this.terminalId)
  }

  write(data: string): OwnerInputVerdict {
    // The producer guard runs BEFORE the bytes reach the child (Sol r4 P0-1a):
    // preemption after proc.write cannot stop a competing submission, only
    // relabel it. A refused write — failed preemption OR a producer holding
    // the lease (Sol r6 P0-1, extended to owner holders per r7 P0-2) —
    // delivers nothing and announces nothing. The verdict is RETURNED (r7
    // P0-2): a refusal used to vanish into a void return, so HTTP/CLI callers
    // waited out quiescence over bytes that never landed. Legacy callers that
    // ignore the return lose nothing.
    //
    // A submitting canvas Enter needs no async lease hold here: the guard
    // verdict and proc.write share one synchronous stretch, so the classify →
    // submit sequence IS an acquire-submit-release with no window a second
    // producer could enter.
    const verdict = this.beforeOwnerInput?.(this.terminalId, data) ?? 'allow'
    if (verdict !== 'allow') {
      this.lastRefusalInfo = { verdict, at: Date.now() }
      return verdict
    }
    if (this.inputSealed) {
      this.lastRefusalInfo = null
      this.send(data)
      return 'allow'
    }
    // WRITE-AHEAD provenance (Sol r10 P0-1), after the verdict — refused
    // bytes never cross, so they never dirty — and BEFORE proc.write: the
    // pane outlives this process, and the durable dirty fact must land first
    // so a crash mid-keystroke leaves at worst a false-dirty the normal
    // clears (downstream witness, proven clear, proven pane death) resolve,
    // never a false-clean box the next process would dispatch into. `data`
    // rides along so pure navigation (mouse, arrows) does not mark. A mark
    // that CANNOT COMMIT refuses the write outright (Sol r11 P0-1): an
    // unprotected byte in a pane that outlives us is the false-clean crash
    // window itself, so the WAL failing must fail the keystroke, not the
    // guarantee.
    if (!defaultProducerLease().noteBytesEntering(this.terminalId, data)) {
      this.lastRefusalInfo = { verdict: 'refused', at: Date.now() }
      return 'refused'
    }
    this.lastRefusalInfo = null
    this.send(data)
    // Every input path (renderer keystrokes, `cookrew ask`, routines) funnels
    // through here, so turn tracking can observe prompts uniformly.
    this.emit('input', data)
    return 'allow'
  }

  /**
   * Keys answering the agent's own menu (main/menu-answer.ts). The owner's
   * guard holds as for any key, but they never reach the agent's input box, so
   * they do not dirty it and the tracker does not read them as a prompt being
   * typed: a digit here would show up as a draft, and refuse the next dispatch.
   */
  writeMenuKeys(data: string, inMenu: boolean): OwnerInputVerdict {
    if (this.disposed) return 'refused'
    const verdict = (inMenu ? this.beforeMenuKeys : this.beforeOwnerInput)?.(this.terminalId, data) ?? 'allow'
    if (verdict !== 'allow') {
      this.lastRefusalInfo = { verdict, at: Date.now() }
      return verdict
    }
    this.lastRefusalInfo = null
    this.send(data)
    return 'allow'
  }

  /** The screen once everything received so far is parsed: xterm parses after write returns. */
  settledViewport(): Promise<string> {
    return new Promise((resolve) => {
      if (this.disposed) return resolve('')
      this.screen.write('', () => resolve(this.viewportText()))
    })
  }

  /**
   * The still-current refusal of the most recent owner write, or null once a
   * write has flowed again. See lastRefusalInfo for why this exists beside
   * write()'s own return.
   */
  lastRefusal(): { verdict: Exclude<OwnerInputVerdict, 'allow'>; at: number } | null {
    return this.lastRefusalInfo
  }

  /**
   * The owner-submit primitive's OWN delivery through this PTY (Sol r7 P0-2)
   * — `ownerSubmit` in ask.ts, and nothing else. The primitive has already
   * performed everything the guard would: it holds the producer lease as the
   * owner, refused if any other producer held it, and ran the armed-dispatch
   * preemption. Routing its bytes back through the guard would make the
   * holder refuse itself (the guard refuses ALL untagged bytes while a lease
   * is held). The input event stays untagged: these ARE owner bytes, and the
   * tracker must learn the prompt from them exactly as it does from typing.
   */
  writeFromOwner(data: string): boolean {
    // Tagged paths mark too (Sol r10 P0-1): the WAL cares that bytes entered
    // the box, not which producer's door they came through. A mark that
    // cannot commit refuses the write (Sol r11 P0-1) — false, no byte, no
    // input event — and ownerSubmit surfaces the refusal.
    if (this.inputSealed) {
      this.send(data)
      return true
    }
    if (!defaultProducerLease().noteBytesEntering(this.terminalId, data)) return false
    this.send(data)
    this.emit('input', data)
    return true
  }

  /**
   * The dispatch engine's OWN delivery through this PTY — the reattach
   * fallback, and nothing else (Sol r4 P0-1a/b). Bypasses the owner guard
   * (the dispatch must not preempt itself) and tags the input event with its
   * source, so the tracker's fallback exemption keys on PROVENANCE, never on
   * byte equality — an owner typing the identical bytes is still an owner.
   */
  writeFromDispatch(data: string): boolean {
    // The dispatch's paste marks with its PRODUCER IDENTITY and body (Sol
    // r11 P0-3) before the paste crosses: a crash between paste and CR must
    // adopt as everyone-blocking delivery residue — an owner Enter beside a
    // dead dispatch's brief is the combined submit this plane forbids — and
    // only the transcript witnessing the delivered prompt consumed (or
    // proven pane death) clears it. A mark that cannot commit refuses the
    // write (Sol r11 P0-1): the caller's stillValid/landing checks read the
    // undelivered paste honestly, and its later bare CR submits an empty
    // box, which every hosted TUI treats as a no-op.
    if (!paneInputs.drive(this.terminalId)) return false
    if (!defaultProducerLease().noteDispatchBytesEntering(this.terminalId, data)) return false
    this.send(data)
    this.emit('input', data, 'dispatch')
    return true
  }

  /**
   * Announce input that reached the agent WITHOUT passing through write —
   * a herdr-native ask submits the prompt server-side, so the only way turn
   * tracking hears about it is this. Same event, same payload shape.
   */
  noteExternalInput(data: string): void {
    if (!this.inputSealed) this.emit('input', data)
  }

  /**
   * A WIDEN IS FOLLOWED BY A DIP (owner's desktop after the phone,
   * 2026-10-31: the live view showed phone-width rows three and four abreast).
   *
   * Claude Code redraws its whole conversation when the terminal gets
   * NARROWER, and only when idle; on a widen it redraws nothing, and what is
   * left on screen is herdr's reflow, which joins rows to the row after them.
   * So after a widen settles (WIDEN_SETTLE_MS) the pane dips one column
   * narrower for DIP_MS and comes back: the dip makes Claude Code redraw, one
   * column short of the width, which only leaves a margin.
   *
   * Never PAST the width asked for (it went one column past until
   * 2026-10-31): a render Claude Code makes at the wider size can land after
   * the pane is back, and then every padded row spills onto a row of its own
   * — a blank row under every line, and the input box jumping. A late render
   * at the dip's narrower size spills nothing.
   *
   * A one-column widen is the end of a dip (here, or a viewer's repaint kick)
   * and is not dipped again.
   */
  resize(cols: number, rows: number): void {
    if (this.widenTimer !== null) {
      clearTimeout(this.widenTimer)
      this.widenTimer = null
    }
    const widened = cols > this.screen.cols + 1
    this.applySize(cols, rows)
    if (!widened || cols < 21) return
    this.widenTimer = setTimeout(() => {
      if (this.disposed) return
      this.applySize(cols - 1, rows)
      this.widenTimer = setTimeout(() => {
        this.widenTimer = null
        if (!this.disposed) this.applySize(cols, rows)
      }, DIP_MS)
    }, WIDEN_SETTLE_MS)
  }

  private applySize(cols: number, rows: number): void {
    const changed = cols !== this.screen.cols || rows !== this.screen.rows
    try {
      this.proc?.resize(cols, rows)
      this.screen.resize(cols, rows)
    } catch (error) {
      console.error('PTY resize failed:', error)
      return
    }
    // A geometry change invalidates every viewer's screen, because herdr's
    // deltas address the cursor ABSOLUTELY against the pane geometry (see
    // replayFrame). Re-serialize at the NEW size and push it to viewers so
    // nobody keeps applying fresh deltas onto stale addressing — this is what
    // tmux gave away for free by fully repainting on every attach and resize.
    //
    // Emitted as 'replay', NOT 'data': the turn tracker listens on 'data' to
    // decide whether the agent is producing output, and a synthetic
    // full-screen repaint there reads as agent activity — it would reset
    // quiescence and mint phantom checkpoints. Only viewers subscribe here.
    if (changed && !this.disposed) {
      this.emit('resized', { cols, rows })
      this.emit('replay', this.replayFrame())
    }
  }

  /**
   * A faithful ANSI repaint of the mirror at its CURRENT geometry — the
   * baseline a viewer must apply BEFORE any live delta.
   *
   * The old baseline was `viewportText()`, plain text with the escapes
   * stripped. Under tmux that was survivable: tmux fully repaints on every
   * attach and resize, so a viewer that started from an approximation was
   * corrected within one frame. herdr does not — its chrome-off client
   * optimizes to dirty-region repaints with ABSOLUTE cursor addressing bound
   * to the pane geometry (measured: 0 idle bytes). Apply those to a screen
   * that was seeded with unstyled, unwrapped text at a different width and
   * the addresses land in the wrong cells: doubled line spacing and blocks out
   * of order — the scrambled transcripts users only ever saw in herdr mode.
   *
   * Serializing the headless mirror instead reproduces colours, attributes,
   * wrapping and cursor position, so the viewer's grid matches the mirror cell
   * for cell and the absolute addresses in later deltas mean what they say.
   *
   * The leading clear resets both screen and scrollback: a reattach must not
   * append this frame under whatever the viewer was showing before.
   */
  /**
   * A replay frame carrying the pane's history (buildSeededFrame), for ONE
   * viewer that asked — never broadcast: a desktop scrolling must not push
   * kilobytes of history to a phone watching the same card. The history is
   * read off-thread; the screen is serialized the moment it lands, so the
   * frame is the mirror's state at the instant it is sent and the deltas
   * after it apply cleanly. Null when the backend cannot read history.
   */
  async seedFrame(lines: number, nonce: string): Promise<string | null> {
    return this.seedFrameAt(lines, nonce)
  }

  /** The screen the viewer sees, as text rows (the alternate screen when herdr is on it). */
  private screenText(): string[] {
    const buffer = this.screen.buffer.active
    const rows: string[] = []
    for (let y = buffer.baseY; y < buffer.baseY + this.screen.rows; y++) rows.push(buffer.getLine(y)?.translateToString(true) ?? '')
    return rows
  }

  private async seedFrameAt(lines: number, nonce: string): Promise<string | null> {
    if (this.disposed || !this.mux.historyAnsiAsync) return null
    const history = await this.mux.historyAnsiAsync(this.sessionName, Math.min(SEED_MAX_LINES, Math.max(1, lines)) + this.screen.rows)
    if (this.disposed || history === null) return null
    try {
      return buildSeededFrame(this.screen, this.serializer, history, nonce, this.screenText())
    } catch (error) {
      console.error('PTY seed serialize failed:', error)
      return null
    }
  }

  replayFrame(): string {
    if (this.disposed) return ''
    try {
      return buildReplayFrame(this.screen, this.serializer)
    } catch (error) {
      // Never let a serialize failure take down an attach: fall back to the
      // pre-existing plain-text baseline rather than showing nothing.
      console.error('PTY replay serialize failed, falling back to text:', error)
      return CLEAR_SCREEN + this.viewportText() + '\r\n'
    }
  }

  /**
   * The geometry a viewer must adopt before applying `replayFrame()`. Sent
   * first in an attach so the client's xterm is built at the mirror's size:
   * the frame's wrapping is baked in at these columns, and a client that
   * paints it at its own width re-wraps every long line.
   */
  geometry(): { cols: number; rows: number } {
    return { cols: this.screen.cols, rows: this.screen.rows }
  }

  /** Current screen width in columns (viewportText lines never exceed it). */
  get cols(): number {
    return this.screen.cols
  }

  /** Current screen height in rows. */
  get rows(): number {
    return this.screen.rows
  }

  /** Milliseconds since the process last produced output. */
  idleFor(): number {
    return this.lastOutputAt === 0 ? Number.POSITIVE_INFINITY : Date.now() - this.lastOutputAt
  }

  /**
   * True once the screen has held words since its client attached. Until then an empty viewport
   * is a screen not read yet, not a blank pane (socket-server.ts · screenToCheck).
   */
  hasShown(): boolean {
    return this.shown
  }

  /** Plain-text rendering of the current viewport (what `cookrew check` returns). */
  viewportText(): string {
    if (this.disposed) return ''
    const buffer = this.screen.buffer.active
    const lines: string[] = []
    const start = Math.max(0, buffer.length - this.screen.rows)
    for (let i = start; i < buffer.length; i += 1) {
      const line = buffer.getLine(i)
      lines.push(line ? line.translateToString(true) : '')
    }
    return lines.join('\n').replace(/\n+$/g, '')
  }

  /** Full scrollback + viewport text, used to diff before/after an `ask`. */
  fullText(): string {
    if (this.disposed) return ''
    const buffer = this.screen.buffer.active
    const lines: string[] = []
    for (let i = 0; i < buffer.length; i += 1) {
      const line = buffer.getLine(i)
      lines.push(line ? line.translateToString(true) : '')
    }
    return lines.join('\n').replace(/\n+$/g, '')
  }

  /**
   * Drop the PTY (the tmux client) without ending the tmux session — the
   * session detaches and keeps running for the next attach. Used on workspace
   * switch and app quit so terminals persist.
   */
  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    if (this.reattachTimer !== null) {
      clearTimeout(this.reattachTimer)
      this.reattachTimer = null
    }
    if (this.widenTimer !== null) {
      clearTimeout(this.widenTimer)
      this.widenTimer = null
    }
    try {
      this.proc?.kill()
    } catch (error) {
      console.error('PTY kill failed:', error)
    }
    // Words held for a pane this mirror never reached went nowhere: whoever typed them hears ('unsent').
    const lost = this.unsent
    this.unsent = []
    if (lost.length > 0) {
      try {
        this.emit('unsent', lost)
      } catch (error) {
        console.error('PTY unsent-input handling failed:', error)
      }
    }
    this.attachSettled(false)
    this.screen.dispose()
  }

  /**
   * True when dispose() (detach) initiated the client exit — a workspace
   * switch or app quit, NOT the agent dying. Exit listeners use this to
   * ignore detaches (e.g. the agent registry only deactivates real exits).
   */
  get wasDisposed(): boolean {
    return this.disposed
  }

  /** When this mirror began, for telling a failed start from a run that ended. */
  readonly startedAt = Date.now()

  /** Raw output tail: the screen may not have parsed the process's last words when it exited. */
  get outputTail(): string {
    return this.attachOutputTail
  }

  /** The attach child: the agent itself only when no backend stands between (usesTmux false). */
  get pid(): number | null {
    return this.proc?.pid ?? null
  }

  private childHasExited = false

  /**
   * node-pty's own child, for judging a direct session's end (terminal-pid.ts):
   * exited by node-pty's exit event, ended through node-pty, never by a pid.
   */
  get ownChild(): { readonly exited: boolean; terminate(): void } {
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const session = this
    return {
      // Read live at every poll: the exit lands after the close.
      get exited() {
        return session.childHasExited
      },
      terminate: () => session.proc?.kill()
    }
  }

  /** Terminate the tmux session for good (explicit close: ⌘W / dismiss). */
  killSession(): void {
    if (!this.usesTmux) return
    activeMux?.killSession(this.sessionName)
  }

  /**
   * Scroll the pane's view to the most recent occurrence of `text`. Always
   * restarts from the live tail so successive jumps land deterministically
   * regardless of the current scroll position.
   *
   * Two mechanisms, chosen by capability:
   * - copyModeSearch (tmux): the backend searches its own scrollback.
   * - wheelScrollback (herdr): there is no copy-mode to command, but the
   *   attach client scrolls the pane on wheel input — so the MIRROR is the
   *   search index and the jump is delivered as wheel events written into
   *   the PTY this session already owns. Same user-visible behaviour,
   *   through the input channel instead of a control channel.
   *
   * Without either capability this is a no-op — which under herdr it used to
   * be by accident, and "cannot scroll transcripts" was the user-visible bug.
   */
  jumpToText(text: string): void {
    if (this.disposed) return
    const mux = activeMux
    if (!mux) return
    if (mux.capabilities.copyModeSearch) {
      mux.jumpToText(this.sessionName, text)
      return
    }
    if (mux.capabilities.wheelScrollback) this.wheelJumpTo(text)
  }

  /** Leave scrollback browsing and return the pane to the live tail. */
  exitCopyMode(): void {
    if (this.disposed) return
    const mux = activeMux
    if (!mux) return
    if (mux.capabilities.copyModeSearch) {
      mux.exitCopyMode(this.sessionName)
      return
    }
    if (mux.capabilities.wheelScrollback) this.wheelExitScrollback()
  }

  /**
   * Escape returns a scrolled pane to live (measured: offset 74 -> 0). It is
   * ONLY safe while actually scrolled — at the live tail herdr forwards the
   * Escape to the agent, where it lands as an interrupt in a TUI's input.
   */
  private wheelExitScrollback(): void {
    const offset = activeMux?.scrollState(this.sessionName).scrollRow ?? null
    if (offset !== null && offset > 0) this.send('\x1b')
  }

  /**
   * The wheel-event jump: find the last occurrence of `text` in the mirror,
   * compute how far above the live tail it sits, and scroll there.
   *
   * The mirror is the honest search index here — it is fed by the same
   * transparent attach stream the pane renders, at the same width, so its
   * line offsets and herdr's scrollback offsets agree. Wrapped rows are
   * joined into logical lines before matching (a long prompt spans physical
   * rows; matching row-by-row would never find it). Granularity is the wheel
   * notch, so the landing can be up to WHEEL_LINES-1 rows shy — the target
   * stays in the viewport, which is what a jump promises.
   */
  private wheelJumpTo(text: string): void {
    const rows: BufferRow[] = []
    const buffer = this.screen.buffer.active
    for (let i = 0; i < buffer.length; i += 1) {
      const line = buffer.getLine(i)
      rows.push({ text: line ? line.translateToString(true) : '', wrapped: line?.isWrapped ?? false })
    }
    const notches = planWheelJump(rows, this.screen.rows, text)
    if (notches === null) return
    this.wheelExitScrollback()
    for (let i = 0; i < notches; i += 1) this.send(WHEEL_UP)
  }

  /**
   * Pane scroll state in ONE tmux round-trip (checkpoint-ux item 2):
   * - scrollRow: tmux scroll_position — lines scrolled UP from the live
   *   bottom while in copy-mode (0 = pinned to bottom but browsing); null
   *   when the pane is live or tmux is unavailable.
   * - historySize: tmux history_size — lines scrolled into scrollback since
   *   the tmux session started. Rises with the session (survives our
   *   reattaches) and so orders checkpoints reliably, UNLIKE the in-pane
   *   screen buffer: TUIs repaint in place, so screen-derived counts saturate
   *   at pane rows (the Magpie E2 degenerate-scrollLine bug). It is not
   *   unbounded, though — history_size caps at the 50k history-limit, past
   *   which the oldest lines trim and pre-window anchors go stale (clamp).
   */
  private paneStateCache: { scrollRow: number | null; historySize: number | null } = {
    scrollRow: null,
    historySize: null
  }
  private paneStateAt: number | null = null

  paneScrollState(): { scrollRow: number | null; historySize: number | null } {
    if (!this.usesTmux || this.disposed) return { scrollRow: null, historySize: null }
    return activeMux?.scrollState(this.sessionName) ?? { scrollRow: null, historySize: null }
  }

  /**
   * Same reading for the hot ACTIVITY path — the backend's STALE, fork-free
   * scroll state when it offers one (the herdr host mux serves it from its async
   * inventory instead of forking `herdr pane list`). Falls back to the exact
   * read for backends whose scrollState is already cheap. NEVER feeds an anchor.
   */
  private paneScrollStateStale(): { scrollRow: number | null; historySize: number | null } {
    if (!this.usesTmux || this.disposed) return { scrollRow: null, historySize: null }
    const mux = activeMux
    if (!mux) return { scrollRow: null, historySize: null }
    return (mux.scrollStateStale?.(this.sessionName) ?? mux.scrollState(this.sessionName))
  }

  /**
   * The SAME reading, for callers that run on a hot path and can tolerate a
   * stale one — today that is `activityOf`, which runs once per tracked
   * terminal per activity push.
   *
   * WHY THIS EXISTS. Profiled on the live main process: execFileSync was 5,189ms
   * of 5,475ms total main-thread JS in a 20s window (94.5%), through
   *   execFileSync -> herdr -> readPanes -> panes -> paneFor -> scrollState
   *   -> paneScrollState -> activityOf -> push
   * The herdr host multiplexer resolves a pane by forking the CLI inline, so
   * every push forked once per terminal and the main thread was unavailable for
   * the duration. That is the constant-payload latency Magpie measured from
   * outside: an identical 1,184-byte response at p50 1403ms and min 94ms — the
   * bytes were never the cost, the queue behind the fork was.
   *
   * WHY NOT CACHE `scrollState` ITSELF, which would fix every caller at once:
   * `scrollAnchor()` reads the same value and it becomes TurnRecord.scrollLine,
   * the checkpoint anchor. A stale anchor is a checkpoint that points at the
   * wrong place in the transcript — a mark that lies, which is worse than a
   * mark that is slow. Anchors are read at turn boundaries, not per push, so
   * they keep the exact read and pay the fork.
   *
   * The staleness that IS accepted here is bounded to PANE_STATE_TTL_MS and
   * costs an activity chip that is briefly behind. Tinker verified the axis
   * that would have made this unacceptable: nothing activityOf returns reaches
   * a TurnRecord, so a stale read cannot corrupt the ledger.
   */
  paneScrollStateCached(): { scrollRow: number | null; historySize: number | null } {
    const now = Date.now()
    if (this.paneStateAt !== null && now - this.paneStateAt < PANE_STATE_TTL_MS) {
      return this.paneStateCache
    }
    // The cache MISS reads the STALE, fork-free inventory — not the exact
    // paneScrollState, which forks `herdr pane list` inline. That inline fork on
    // every 500ms miss, once per tracked terminal, was 94.5% of main-thread JS.
    // Anchors keep the exact read (scrollAnchor → paneScrollState); the activity
    // chip a stale reading feeds never reaches a TurnRecord.
    this.paneStateCache = this.paneScrollStateStale()
    this.paneStateAt = now
    return this.paneStateCache
  }

  /** Live scroll position only (see paneScrollState). */
  scrollRow(): number | null {
    return this.paneScrollState().scrollRow
  }

  /** Checkpoint anchor: history_size now — rises with the session, caps at the
   *  50k history-limit (null without tmux). */
  scrollAnchor(): number | null {
    return this.paneScrollState().historySize
  }

  /**
   * scrollAnchor() without the wait, where the backend can be asked beside the
   * main thread (herdr: the exact reading was a child process waited for at
   * every turn's start). Absent on a backend that answers at once: the caller
   * reads scrollAnchor().
   */
  scrollAnchorSoon(): Promise<number | null> | null {
    if (!this.usesTmux || this.disposed) return null
    const ask = activeMux?.scrollStateAsync
    if (!ask) return null
    return ask.call(activeMux, this.sessionName).then((state) => state.historySize)
  }

}

// Terminals are visibly tmux: the status bar is ON so window/pane management
// and the prefix key are discoverable. The status bar is deliberately STATIC
// (no clock, status-interval 0) — a per-second clock would keep the PTY
// emitting and break `cookrew ask`'s output-quiescence detection.
/**
 * How stale an activity-path pane reading may be. 500ms matches the herdr host
 * multiplexer's own ADMISSION_FRESH_MS, deliberately: that cache already serves
 * pane RESOLUTION stale for the same reason, and two different staleness
 * windows on one backend is a second truth to keep in step.
 */
const PANE_STATE_TTL_MS = 500

const TMUX_CONF = [
  'set -g status on',
  'set -g status-interval 0',
  'set -g status-justify left',
  "set -g status-left '#[bold] cookrew · #S #[nobold] '",
  "set -g status-right ''",
  'set -g status-style "bg=#2d2a20,fg=#e9b949"',
  'set -g window-status-current-style "bg=#ffd600,fg=#2d2a20,bold"',
  'set -g window-status-style "fg=#a8a29e"',
  'set -g mouse on',
  // Mouse-drag copies must land on the system clipboard, not just tmux's
  // buffer: emit OSC 52 to the attached client (xterm's clipboard addon
  // applies it). The Ms override declares the capability for xterm-256color.
  'set -g set-clipboard on',
  "set -ga terminal-overrides ',xterm-256color:Ms=\\E]52;%p1%s;%p2%s\\007'",
  'set -g history-limit 50000',
  'set -sg escape-time 0',
  'set -g base-index 1',
  'set -g destroy-unattached off',
  'set -g default-terminal "xterm-256color"'
].join('\n')

/**
 * Backends in preference order.
 *
 * herdr is preferred where it exists because it is the only backend that gives
 * persistence on EVERY platform — tmux does not exist on Windows, and `direct`
 * loses the agent when the app closes. `COOKREW_MULTIPLEXER` forces one
 * explicitly, which is the escape hatch for a machine where herdr misbehaves.
 */
export function multiplexerOrder(
  preference: string | undefined,
  candidates: Multiplexer[]
): Multiplexer[] {
  if (!preference) return candidates
  const chosen = candidates.filter((m) => m.id === preference)
  // An unknown name falls through to the default order rather than leaving
  // Cookrew with no host at all.
  return chosen.length > 0 ? [...chosen, ...candidates.filter((m) => m.id !== preference)] : candidates
}

export interface PtyManagerOptions {
  /**
   * This instance's identity for the herdr owner claim: its userData path,
   * the same key the single-instance lock uses.
   */
  instance?: string
}

export class PtyManager {
  private sessions = new Map<string, PtySession>()
  /** Hears each new session, by terminal: a viewer of one that ended goes on with the next (onSpawn). */
  private readonly spawned = new EventEmitter().setMaxListeners(0)
  /**
   * Set when another live Cookrew owns the herdr session: the line to log
   * before exiting. While set, this instance hosts on the inert direct
   * backend and has not run a single session command.
   */
  readonly hostRefusal: string | null
  private readonly claimDir: string | null
  private readonly claimDeps: ClaimDeps
  private hostClaim: ClaimVerdict | null

  /**
   * Which workspace holds each live PTY (multi-instance step 2). ONE map, one
   * index over it — see pty-scope.ts for why sharding would break both the
   * orphan reaper's fail-safe and the flat pane-inventory cost curve.
   */
  private readonly ownership = new PtyOwnership()
  readonly runtimeDir: string
  readonly socketPath: string
  private tmuxConf: string
  private herdrConf: string

  /**
   * Backend death fan-out (Sol r1 P1): the supervisor's detection must reach
   * the dispatch plane so every open record its panes hosted is stamped
   * interrupted — never left to the ten-minute sweep. Late-bound because the
   * dispatch service is constructed after the manager; called only long
   * after both exist.
   */
  onBackendDeath: ((why: string) => void) | null = null

  constructor(options: PtyManagerOptions = {}) {
    // Wire the durable input-provenance WAL into the process-wide producer
    // lease (Sol r10 P0-1). Done HERE — the PTY plane's boot, before any
    // session exists or any terminal id is queried — so every write path's
    // WAL-first mark and every first-sight adoption consult the same store.
    // Tests never construct a PtyManager, so their leases stay pure memory
    // unless they inject a store themselves.
    defaultProducerLease().attachProvenance(defaultInputProvenance())
    // Fixed (pid-independent) so a tmux session's baked-in COOKREW_SOCKET /
    // COOKREW_CLI paths stay valid across app restarts — the whole point of
    // persisting terminals in tmux.
    // TMPDIR is the launcher's, so the dir published last time wins (publishedRuntimeDir).
    const facts = { platform: process.platform, uid: process.getuid?.() ?? null, ownerOf }
    this.runtimeDir = publishedRuntimeDir(path.join(COOKREW_HOME, 'socket'), facts) ?? runtimeDirFor({ tmp: tmpdir(), ...facts })
    mkdirSync(this.runtimeDir, { recursive: true, mode: 0o700 })
    // Windows under the native app: a named pipe (cli-transport.ts · cliPipeName).
    this.socketPath = windowsPanesOn() ? cliPipeName(this.runtimeDir) : path.join(this.runtimeDir, 'cookrew.sock')
    this.tmuxConf = path.join(this.runtimeDir, 'cookrew.tmux.conf')
    installPaneExitHook(this.runtimeDir)
    writeFileSync(this.tmuxConf, [TMUX_CONF, ...paneExitConf(this.runtimeDir)].join('\n'))
    this.herdrConf = path.join(this.runtimeDir, 'cookrew.herdr.toml')
    writeFileSync(this.herdrConf, HERDR_CONF)
    // The backend is chosen here because this is where the config file it
    // needs is written. Published module-wide so the session reaper and every
    // PtySession share ONE instance (and one availability probe).
    // Selection, not assumption: tmux when it is there, the direct backend
    // otherwise. On Windows tmux does not exist and herdr cannot host a
    // terminal, so `direct` is what the release actually runs on.
    const candidates = multiplexerOrder(multiplexerPreference(), [
      new HerdrHostMultiplexer({ session: HERDR_SESSION, configPath: this.herdrConf, folderGone: (dir) => folderFailure(dir) !== null }),
      new TmuxMultiplexer({ configFile: this.tmuxConf }),
      new DirectMultiplexer()
    ])
    // The owner claim is settled BEFORE any session command: a second
    // Cookrew that finds a live owner refuses here (host-claim.ts) and the
    // herdr branch below never runs for it.
    this.claimDir = herdrSessionDir(HERDR_SESSION, process.env)
    this.claimDeps = processClaimDeps(options.instance ?? `${homedir()}#${process.pid}`)
    const plan = planHost({
      candidates,
      inert: new DirectMultiplexer(),
      claimDir: this.claimDir,
      deps: this.claimDeps
    })
    this.hostRefusal = plan.refusal
    this.hostClaim = plan.claim
    if (plan.claim?.kind === 'unknown') {
      console.error(`herdr owner claim could not be taken (${plan.claim.reason}) — the boot reap will close nothing`)
    }
    const roles = plan.roles
    setMultiplexer(roles.host)
    setBackends(plan.backends)
    // A dead herdr server means every agent is dead until it returns; the
    // supervisor turns that from "until the next app launch" into ~15s.
    if (roles.host instanceof HerdrHostMultiplexer) {
      roles.host.startSupervisor(undefined, (why) => this.onBackendDeath?.(why))
      // Seed the admission inventory at boot so the first dispatch never
      // answers from an empty snapshot (and never forks inline either).
      roles.host.primeAdmissionCache()
    }

    // Agent state as the backend itself has it, when it has one. The feed is
    // told whenever a terminal is made — see spawn(): it looks at once, and
    // keeps its short beat for the agent that starts there.
    if (roles.host.capabilities.agentLifecycle) {
      const feed = new HerdrStatusFeed({ ask: createStatusAsk(HERDR_SESSION, this.herdrConf) })
      setStatusFeed(feed)
      feed.start()
    }
  }

  /**
   * Install the CLI next to the socket so PATH injection finds `cookrew`.
   * The entry is a shell wrapper because a bare `cookrew` file with ESM
   * `import`s would be parsed as CommonJS by node, and because it runs on this
   * app's own binary rather than on a Node the machine may not have
   * (cli-shim.ts).
   */
  installCli(cliSource: string, runtime: string = process.execPath): void {
    // Publish the socket at a STABLE path so a `cookrew` on the system PATH can
    // find it without guessing.
    //
    // The runtime dir lives under the OS temp dir, and that is NOT derivable
    // from another process: on macOS TMPDIR is per-user
    // (/var/folders/.../T), and a shell without TMPDIR makes os.tmpdir()
    // answer '/tmp' instead — a different, wrong socket. Measured from an
    // `env -i` shell. ~/.cookrew is stable for every process this user runs.
    try {
      mkdirSync(COOKREW_HOME, { recursive: true })
      writeFileSync(path.join(COOKREW_HOME, 'socket'), this.socketPath)
      publishCliRuntime(COOKREW_HOME, runtime)
    } catch (error) {
      // A missing pointer only costs the PATH-installed CLI its default; panes
      // still get COOKREW_SOCKET injected directly.
      console.error('Publishing the socket pointer failed:', error)
    }
    const script = path.join(this.runtimeDir, 'cookrew.mjs')
    copyFileSync(cliSource, script)
    // `cookrew mcp` loads its server from beside the CLI (cli/cookrew-mcp.mjs).
    const mcpSource = path.join(path.dirname(cliSource), MCP_SCRIPT)
    if (existsSync(mcpSource)) copyFileSync(mcpSource, path.join(this.runtimeDir, MCP_SCRIPT))
    else console.error(`The MCP server is missing beside the CLI: ${mcpSource}`)
    // `crew` is the short name (owner, 2026-11-01): the same CLI, fewer keys.
    // Briefs and docs keep spelling `cookrew`, so one grep still finds them.
    for (const name of CLI_NAMES) {
      const wrapper = path.join(this.runtimeDir, name)
      writeFileSync(wrapper, cliWrapper(script, runtime))
      chmodSync(wrapper, 0o755)
      // Windows under the native app: PowerShell panes run cookrew.cmd (cli-shim.ts · cliCmdWrapper).
      if (windowsPanesOn()) writeFileSync(`${wrapper}.cmd`, cliCmdWrapper(script, runtime))
    }
    // The ACP host beside it (cli/cookrew-acp.mjs and cli/host/): what a card runs
    // for an agent with no terminal UI of its own. Same app Node, same wrapper.
    const hostSource = path.join(path.dirname(cliSource), HOST_SCRIPT)
    const hostLib = path.join(path.dirname(cliSource), HOST_LIB)
    const host = path.join(this.runtimeDir, HOST_SCRIPT)
    if (existsSync(hostSource) && existsSync(hostLib)) {
      copyFileSync(hostSource, host)
      cpSync(hostLib, path.join(this.runtimeDir, HOST_LIB), { recursive: true })
      const wrapper = path.join(this.runtimeDir, HOST_NAME)
      writeFileSync(wrapper, cliWrapper(host, runtime))
      chmodSync(wrapper, 0o755)
      if (windowsPanesOn()) writeFileSync(`${wrapper}.cmd`, cliCmdWrapper(host, runtime))
    } else {
      console.error(`The ACP host is missing beside the CLI: ${hostSource}`)
    }
  }

  /**
   * Apply the tmux config to an already-running cookrew server, so sessions that
   * survived a restart pick up config changes (e.g. the status bar) without a
   * server kill. No-op if the server isn't up yet — the next `new-session -f`
   * loads it.
   */
  reloadTmuxConfig(): void {
    activeMux?.reloadConfig()
  }

  spawn(
    options: Omit<PtySessionOptions, 'socketPath' | 'cliDir' | 'tmuxConf'>,
    workspaceId?: string
  ): PtySession {
    if (workspaceId) this.ownership.claim(options.terminalId, workspaceId)
    const existing = this.sessions.get(options.terminalId)
    if (existing) return existing
    // Started at the size the pane last had (pane-sizes.ts): the mirror's
    // attach sizes the shared pane, and the default would shrink it.
    const known = options.cols === undefined && options.rows === undefined ? paneSizes().get(options.terminalId) : null
    const session = new PtySession({
      ...options,
      ...(known ? { cols: known.cols, rows: known.rows } : {}),
      socketPath: this.socketPath,
      cliDir: this.runtimeDir,
      tmuxConf: this.tmuxConf
    })
    // Delete only when the map still points at THIS session: node-pty drains
    // 'exit' late (see the onData note above), so a killed predecessor's exit
    // can land AFTER its replacement registered — an instance-blind delete
    // would clobber the live session from the map (the restore "running
    // flag" bug: pane alive, ptys.get() undefined, kill() then no-ops).
    session.on('exit', () => {
      if (this.sessions.get(options.terminalId) !== session) return
      this.sessions.delete(options.terminalId)
      this.ownership.release(options.terminalId)
    })
    this.sessions.set(options.terminalId, session)
    this.spawned.emit(options.terminalId, session)
    session.on('resized', (size: { cols: number; rows: number }) => paneSizes().remember(options.terminalId, size))
    // Every state is said once more as of this spawn: the boot timer takes a
    // state said now as that of a pane that was there before it. A workspace
    // switch spawns every terminal synchronously, so that burst is one look.
    statusFeed()?.refreshSoon()
    // A pane made beside the main thread gets its agent once it is there: the
    // feed keeps its short beat from then.
    session.whenPaneKnown((reattached) => {
      if (reattached) return
      void session.whenAttached().then((up) => {
        if (up) statusFeed()?.watch()
      })
    })
    return session
  }

  get(terminalId: string): PtySession | undefined {
    return this.sessions.get(terminalId)
  }

  /** Runs listener with each session this terminal gets from now on; the answer stops it. */
  onSpawn(terminalId: string, listener: (session: PtySession) => void): () => void {
    this.spawned.on(terminalId, listener)
    return () => void this.spawned.removeListener(terminalId, listener)
  }

  /** Was this terminal spawned for a served session — someone else's seat? */
  isServed(terminalId: string): boolean {
    return this.sessions.get(terminalId)?.isServed ?? false
  }

  /**
   * The still-current refusal of a terminal's most recent owner write (Sol
   * r8 P1). The conductor exposes this over IPC beside the tracker's
   * refusalReason, so the renderer can explain a swallowed keystroke instead
   * of leaving the desktop the one surface where refusals are silent. Null:
   * no session, or the last write flowed.
   */
  lastRefusal(terminalId: string): { verdict: OwnerInputVerdict; at: number } | null {
    return this.sessions.get(terminalId)?.lastRefusal() ?? null
  }

  /**
   * The pid of the process running INSIDE a terminal's tmux pane. Because the
   * boot command `exec`s the agent (claude/codex/...), the pane pid IS the
   * agent process — used to deterministically bind codex rollouts by lsof.
   * Null when there is no live tmux session.
   */
  panePid(terminalId: string): number | null {
    return activeMux?.panePid(sessionNameFor(terminalId)) ?? null
  }

  /** The pane's own process on any backend: with none between, the mirror's child is it. */
  shellPid(terminalId: string): number | null {
    const session = this.sessions.get(terminalId)
    return session && !session.usesTmux ? session.pid : this.panePid(terminalId)
  }

  /**
   * The AGENT's process: the shell's pid, except in a pane whose shell started
   * the agent as a child (herdr's paneAgentPid). What session binding joins on.
   */
  agentPid(terminalId: string): number | null {
    const session = this.sessions.get(terminalId)
    if (session && !session.usesTmux) return session.pid
    const name = sessionNameFor(terminalId)
    return activeMux?.paneAgentPid?.(name) ?? this.panePid(terminalId)
  }

  /** agentPid without holding the thread, where the backend can be asked beside it; else agentPid itself. */
  async agentPidSoon(terminalId: string): Promise<number | null> {
    const session = this.sessions.get(terminalId)
    if (session && !session.usesTmux) return session.pid
    const mux = activeMux
    if (!mux?.paneAgentPidAsync) return this.agentPid(terminalId)
    return mux.paneAgentPidAsync(sessionNameFor(terminalId))
  }

  /**
   * How the LIVE pane was actually launched: the command tmux ran and when it
   * ran it. Both survive restarts, because `new-session -A` reattaches the
   * existing session and silently ignores the command we would pass today —
   * so this, not the node's stored command, is what the running agent obeys.
   * Used to bind a Pi session that a pre-exclusive-dir pane still writes to.
   * Null when there is no live tmux session.
   */
  paneLaunch(terminalId: string): { command: string; startedAtMs: number | null } | null {
    return activeMux?.paneLaunch(sessionNameFor(terminalId)) ?? null
  }

  /** Detach: drop the PTY but keep the tmux session alive for reattach. */
  /**
   * Release a mirror WITHOUT killing the agent behind it.
   *
   * That promise only holds when something else owns the process. Under tmux
   * or herdr the pane survives and dispose() merely drops our view; under the
   * direct backend the PTY IS the agent, so the same call closes its master,
   * the child takes SIGHUP, and a served crew dies mid-conversation — exit
   * 129, no session file, and a caller told "no file-backed agent turn"
   * (2026-08-28, paid door). `persistsAcrossRestart` already states exactly
   * this property, so the guard reads the capability instead of testing for a
   * backend by name.
   */
  detach(terminalId: string): void {
    const session = this.sessions.get(terminalId)
    if (session) {
      // usesTmux is set from mux.capabilities.persistsAcrossRestart (line ~403).
      if (session.usesTmux) {
        session.dispose()
        this.sessions.delete(terminalId)
      }
      // Otherwise the mirror IS the agent: leave it running and let close()
      // (a deliberate end) be the only thing that stops it.
    }
    this.ownership.release(terminalId)
  }

  // ---- per-session scope (multi-instance step 2) ----

  /** The workspace holding a terminal's PTY, if any holds it. */
  workspaceOfTerminal(terminalId: string): string | undefined {
    return this.ownership.workspaceOf(terminalId)
  }

  /** Does this process hold a live PTY for that terminal? */
  isLive(terminalId: string): boolean {
    return this.sessions.has(terminalId)
  }

  /**
   * Detach every PTY one workspace holds, returning the ids detached. The
   * per-session teardown: used when a session drains, where the old code
   * detached whatever the outgoing canvas happened to list.
   *
   * By detach()'s rule: only a session whose backend outlives it (usesTmux)
   * is disposed. On the direct backend the mirror IS the agent, so a drained
   * workspace's shells were killed 15 s after nobody looked at them, and the
   * liveness sweep then retired their agents.
   */
  detachWorkspace(workspaceId: string): string[] {
    const ids = this.ownership.releaseWorkspace(workspaceId)
    for (const id of ids) {
      const session = this.sessions.get(id)
      if (session?.usesTmux) {
        session.dispose()
        this.sessions.delete(id)
      }
    }
    return ids
  }

  /**
   * Close for good: end the pane, then drop the PTY. Reaches a pane with no
   * mirror too: a relaunched app holds none for the panes it finds running, and
   * a kill that looked only at its own map left them going (box test 2, bug 1).
   *
   * Fire and forget. Whoever TELLS anyone the agent is gone wants killAndWait.
   */
  kill(terminalId: string): void {
    this.closeNow(terminalId)
    this.ownership.release(terminalId)
  }

  /**
   * kill() for an agent put to sleep (index.ts · putAgentToSleep): the pane
   * ends beside the main thread where the backend can do that. Only for a
   * session the backend holds; anything else is closed as kill() closes it.
   */
  killSoon(terminalId: string): void {
    const session = this.sessions.get(terminalId)
    if (!activeMux?.closeSessionSoon || (session && !session.usesTmux)) return this.kill(terminalId)
    activeMux.closeSessionSoon(sessionNameFor(terminalId))
    session?.dispose()
    this.sessions.delete(terminalId)
    this.ownership.release(terminalId)
  }

  private closeNow(terminalId: string): void {
    const session = this.sessions.get(terminalId)
    if (session) {
      session.killSession()
      session.dispose()
      this.sessions.delete(terminalId)
      return
    }
    killTmuxSessionByName(sessionNameFor(terminalId))
  }

  /**
   * Kill a terminal and WAIT until it is really gone: the pane and its root
   * process, or THROW.
   *
   * `kill()` returns before the backend has torn the session down, so an
   * immediate respawn races it: `new-session -A` attaches to the dying session
   * and the teardown lands last, leaving the agent dead. Endpoint restore
   * rebinds a session and reboots in one motion, so it must await the death
   * first.
   *
   * THROWS when the pane or its process survives the deadline (H5): resolving
   * silently let restore rebind + respawn onto a session that was never killed,
   * and let a card say killed over a process still running. See pane-end.ts.
   */
  async killAndWait(terminalId: string, timeoutMs = 5000): Promise<void> {
    const end = await this.endTerminal(terminalId, timeoutMs)
    if (!end.ended) {
      // The pane SURVIVED the kill deadline: its input box is still real, so
      // the WAL fact protecting it must stand — and an unconfirmed dispatch
      // delivery hardens to contamination, fail-closed (Sol r11 P1).
      defaultProducerLease().noteKillFailed(terminalId)
      throw new Error(`terminal '${sessionNameFor(terminalId)}' did not end: ${end.reason}`)
    }
    // POSITIVELY proven pane death — the one event that may clear the box's
    // durable provenance (Sol r11 P1): the input box the fact described no
    // longer exists anywhere. Logical retirement (lease.retire) happened at
    // the caller before the kill and deliberately kept the fact until now.
    defaultProducerLease().clearProvenanceOnDeath(terminalId)
  }

  /**
   * End a terminal wherever it runs: the host backend, and any other backend
   * still holding its session (a migration left two populations once). The
   * mirror's own child is the process when the mirror IS the agent (direct).
   */
  private async endTerminal(terminalId: string, timeoutMs: number): Promise<PaneEnd> {
    const name = sessionNameFor(terminalId)
    const session = this.sessions.get(terminalId)
    const others = allBackends.filter((mux) => mux !== activeMux && mux.available() && mux.sessionExists(name))
    const held = [...(activeMux ? [activeMux] : []), ...others]
    // node-pty's own child (a direct session), or the one an earlier end left
    // running: judged by node-pty's exit, never by its pid (terminal-pid.ts).
    const own = session && !session.usesTmux ? session.ownChild : (survivors.get(terminalId)?.child ?? null)
    // A pid is signalled only once its start time names it (terminal-pid.ts).
    const root = terminalPid({
      remembered: () => survivors.get(terminalId),
      forget: () => survivors.delete(terminalId),
      panePid: () =>
        session && !session.usesTmux ? session.pid : (activeMux?.panePid(name) ?? others[0]?.panePid(name) ?? null),
      fact: (pid) => processFact(pid),
      taken: pidTaken,
      kill: (pid, signal) => process.kill(pid, signal)
    })
    const judge = childJudge(root, own)
    const end = await endPane(
      {
        pid: () => root.pid(),
        close: () => {
          this.closeNow(terminalId)
          this.ownership.release(terminalId)
          for (const mux of others) mux.killSession(name)
        },
        exists: async () => {
          const answers = await Promise.all(held.map((mux) => presenceOf(mux, name)))
          if (answers.includes(true)) return true
          return answers.includes(null) ? null : false
        },
        alive: judge.alive,
        signal: judge.signal
      },
      timeoutMs
    )
    if (end.ended) survivors.delete(terminalId)
    else if (end.pid !== null) survivors.set(terminalId, { pid: end.pid, started: root.identity(), ...(own ? { child: own } : {}) })
    return end
  }

  /**
   * Startup reaper: close cookrew sessions owned by no terminal node (past
   * workspace-delete leaks, crash-stranded agents). Returns the reaped names.
   * Guarded (orphan-reap.ts): only panes proved this store's, only by the
   * herdr session's claimed owner, only with a store that owns at least one
   * live pane, and never more than a handful per boot. Foreign sessions are
   * never touched (naming guard).
   */
  reapOrphanSessions(ownedTerminalIds: Iterable<string>, proved: ReadonlySet<string>): string[] {
    if (!activeMux) return []
    return reapOrphansOn(activeMux, ownedTerminalIds, { claimHeld: this.holdsHostClaim(), proved })
  }

  /**
   * Re-take the herdr owner claim once the single-instance lock is held. A
   * live owner with our own userData is then a predecessor on its way out
   * (the restart race), so it is replaced; a foreign one never is.
   */
  confirmHostClaim(): void {
    if (!(activeMux instanceof HerdrHostMultiplexer) || !this.claimDir) return
    if (this.hostClaim?.kind === 'owned') return
    this.hostClaim = confirmHerdrClaim(this.claimDir, this.claimDeps)
    if (this.hostClaim.kind !== 'owned') {
      const why =
        this.hostClaim.kind === 'unknown' ? this.hostClaim.reason : `held by pid ${this.hostClaim.owner.pid}`
      console.error(`herdr owner claim not confirmed (${why}) — the boot reap will close nothing`)
    }
  }

  /**
   * May this instance close sessions it believes are leaks? Under herdr only
   * with the owner claim in hand; tmux and direct keep their old behaviour
   * (the planner's familiar-store and cap guards still apply).
   */
  holdsHostClaim(): boolean {
    if (!(activeMux instanceof HerdrHostMultiplexer)) return true
    return this.hostClaim?.kind === 'owned'
  }

  /** App quit: detach everything so sessions survive for the next launch. */
  disposeAll(): void {
    // Stop the singleton status feed immediately. Shutdown can spend several
    // seconds draining asks/folds after this method returns; relying on
    // process exit would keep it asking herdr throughout that whole tail.
    setStatusFeed(null)
    for (const session of this.sessions.values()) session.dispose()
    this.sessions.clear()
    for (const id of this.ownership.all()) this.ownership.release(id)
    // The panes outlive us; the claim does not. Only removed while ours.
    if (this.hostClaim?.kind === 'owned' && this.claimDir) {
      releaseHerdrClaim(this.claimDir, this.claimDeps)
      this.hostClaim = null
    }
  }
}
