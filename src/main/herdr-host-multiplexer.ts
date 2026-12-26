// herdr as the HOST backend — the tmux replacement.
//
// THIS REVERSES AN EARLIER VERDICT, SO THE EVIDENCE IS RECORDED HERE
// ------------------------------------------------------------------
// herdr-multiplexer.ts (read-only) states that herdr cannot host a terminal:
// `session attach` returned 97,553 bytes of TUI repaint against tmux's 2,090,
// and typed input was never echoed. Both measurements were real; both were the
// WRONG EXPERIMENT, and the conclusion drawn from them was wrong:
//
//   1. They ran against the user's own herdr config, with the sidebar, tab bar,
//      pane borders and scrollbars on. That chrome IS the 97KB — it is not
//      inherent to attaching.
//   2. Input was pushed over the SOCKET (`pane send-text`) while the stream was
//      read from an attached client. The client never saw a keystroke, so of
//      course nothing echoed. Cookrew types into the client's stdin.
//
// Re-measured with a Cookrew-owned config (chrome off) and input written to the
// PTY, `herdr agent attach <pane>` gives:
//
//   boot paint            56 KB, once
//   idle bytes over 3s    0          <- the stream genuinely goes quiet
//   echo latency          27 ms, cursor drawn by the host terminal
//   other panes' content  absent     <- attach is pane-scoped
//   herdr chrome          absent
//   session vs client     session survived the client being killed
//
// The last row is the one that matters most: it is `persistsAcrossRestart`,
// which is the only reason Cookrew runs a multiplexer at all.
//
// WHY THE PANE LABEL IS THE SESSION NAME
// --------------------------------------
// Cookrew addresses terminals by a session name (`cookrew_<terminalId>`), and
// pty.ts's reaper, orphan detection and kill paths are all built on that. herdr
// addresses panes by id (`w1:p3`), which is assigned by herdr and means nothing
// to Cookrew. Rather than introduce a second identity and a store to map
// between them, this backend writes the session name into the pane's LABEL —
// which herdr persists and returns in `pane list`. Lookup is therefore
// stateless and every existing call site keeps working untouched.
//
// WHY THE CLI AND NOT THE SOCKET
// ------------------------------
// The Multiplexer interface is synchronous, and herdr's protocol is a
// line-delimited JSON socket that closes after each reply. Making the interface
// async would ripple through pty.ts and every caller for no user-visible gain,
// so the sync path shells out to `herdr` exactly as the tmux backend shells out
// to `tmux` — the same CommandRunner seam, the same per-call process cost.
// The PUSH path (agent status) is a different concern and does not come through
// this interface; it holds a socket open, because that is what it needs.

import { HARNESS_CARDS, harnessOfCommand } from '../shared/harness-catalog'
import { TEST_WORKER_CAPS } from './pane-env'
import { execFile, execFileSync, spawn, spawnSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import { commandWithArgs, routeExports } from './tmux-multiplexer'
import { promptViaHerdr, submitViaHerdr, waitForAgentState } from './herdr-agent-wait'
import { isTransientHerdrError, runWithHerdrRetry } from './herdr-retry'
import {
  enter,
  herdr,
  leave,
  pollGaps,
  probe,
  quiet,
  run,
  runSteps,
  runStepsAsync,
  sleep,
  type Step,
  type Steps
} from './herdr-steps'
import { newestTold } from './newest-told'
import { herdrAgentName, planAgentNames, uniqueHerdrAgentName, type ListedAgent } from './herdr-agent-name'
import { planTabLabels, type ListedTab } from './herdr-tab-label'
import {
  sanitizeAgentEnv,
  type AttachSpawn,
  type AttachSpec,
  type AttachWatch,
  type CommandRunner,
  type Multiplexer,
  type MultiplexerCapabilities,
  type PaneCardInfo,
  type PaneLaunch,
  type ScrollState, answeredBy, observedRunner } from './multiplexer'
import { HERDR_SESSION } from './herdr-session'
import { startHerdrServerUnderLaunchd } from './herdr-server-launchd'
import { herdrSocketPath } from './herdr-session-claim'
import { createSocketHerdrRunner } from './herdr-socket'

/** Cookrew's own herdr session, isolated from the user's — tmux's `-L cookrew` (herdr-session.ts). */
export { HERDR_SESSION }

/** Bare shells — what a restored husk runs, and what a live agent never is. */
const SHELL_NAMES = /^(sh|bash|zsh|fish|dash|ksh)$/

/**
 * The admission inventory's freshness contract (Sol r4/I6): a snapshot older
 * than this kicks one async refresh behind itself. Shared by existence
 * (sessionExistsCached) and pane RESOLUTION (paneFromInventory) — the same
 * bounded staleness, the same stale-serve discipline.
 */
export const ADMISSION_FRESH_MS = 500

/** An unref'd wait — background retries must never hold the app open. */
const sleepUnref = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    const timer = setTimeout(resolve, ms)
    timer.unref?.()
  })

/** A pane herdr reports in `pane list`. Only the fields Cookrew reads. */
export interface HerdrPane {
  pane_id: string
  label?: string | null
  /** The workspace this pane lives in — herdr always answers it. */
  workspace_id?: string | null
  /** The tab this pane sits in; a pane alone in its tab names it (renameTab). */
  tab_id?: string | null
  /** herdr's own view of which agent runs here — set by report-agent. */
  agent?: string | null
  /** herdr's current lifecycle state for this pane, when it has one. */
  agent_status?: string | null
  terminal_id?: string | null
  cwd?: string | null
  /** What a source reported of the pane, as the listing gives it back (wearsCard reads these three). */
  title?: string | null
  display_agent?: string | null
  tokens?: Record<string, unknown> | null
  /** A herdr client (the owner's own herdr, Alma) has this pane in front. */
  focused?: boolean
  revision?: number
  scroll?: {
    offset_from_bottom?: number
    max_offset_from_bottom?: number
    viewport_rows?: number
  }
}

/**
 * THE PANE ALREADY WEARS THIS CARD, by herdr's own listing: its title (when the card has one),
 * the name herdr's panel shows, and the three identity tokens are what a report would set.
 *
 * A report is one `herdr` child the main thread waits for, and the boot re-asserts every
 * terminal's card (pane-bindings.ts). On the owner's machine that was 57 children one after
 * the other, half a second of a start, and all 57 panes already wore exactly that (measured
 * 2026-12-26: the server had outlived the app, as it does through every update). The
 * metadata is gone only when the SERVER was replaced, and then the listing shows it gone.
 */
export function wearsCard(pane: HerdrPane, card: PaneCardInfo): boolean {
  const tokens = typeof pane.tokens === 'object' && pane.tokens !== null ? pane.tokens : {}
  return (
    (card.title.length === 0 || pane.title === card.title) &&
    pane.display_agent === card.agent &&
    tokens.cookrew_terminal === card.terminalId &&
    tokens.cookrew_workspace === card.workspace &&
    tokens.cookrew_cwd === card.cwd
  )
}

/** The pane as its listing reads once the card was reported on it. */
const wearing = (pane: HerdrPane, card: PaneCardInfo): HerdrPane => ({
  ...pane,
  ...(card.title.length > 0 ? { title: card.title } : {}),
  display_agent: card.agent,
  tokens: {
    ...(typeof pane.tokens === 'object' && pane.tokens !== null ? pane.tokens : {}),
    cookrew_terminal: card.terminalId,
    cookrew_workspace: card.workspace,
    cookrew_cwd: card.cwd
  }
})

/**
 * `{"id":...,"result":{...}}` or `{"id":...,"error":{...}}`.
 * Returns null for an error envelope or unparseable output, because every
 * caller here already has a "no signal" branch and none of them can act on the
 * distinction.
 */
export function parseEnvelope(raw: string): Record<string, unknown> | null {
  try {
    const msg = JSON.parse(raw.trim()) as { result?: unknown; error?: unknown }
    if (!msg || typeof msg !== 'object' || msg.error) return null
    return (msg.result as Record<string, unknown>) ?? null
  } catch {
    return null
  }
}

/** Panes out of a `pane list` envelope, or [] when herdr said anything else. */
export function parsePaneList(raw: string): HerdrPane[] {
  return parsePaneListStrict(raw) ?? []
}

/**
 * STRICT pane-list parse for the ADMISSION path (Sol r8 P1): only a
 * well-formed pane_list envelope — a success result actually carrying a
 * `panes` array — counts as an answer, and an empty array IS a valid answer
 * (a fresh session genuinely has zero panes). Malformed JSON, herdr error
 * envelopes and pane-less results return null so the refresh takes the
 * failure backoff. The lenient parsePaneList above maps all of those to [],
 * which was correct for its callers ("no signal" and "no panes" license the
 * same non-action) but made the refresh's parse-failure backoff unreachable:
 * an exit-0 bad response was PUBLISHED as a successful empty inventory,
 * de-admitting every live agent while resetting the very backoff meant to
 * bound the outage.
 */
export function parsePaneListStrict(raw: string): HerdrPane[] | null {
  const result = parseEnvelope(raw)
  if (result === null) return null
  const panes = result.panes
  if (!Array.isArray(panes)) return null
  // EVERY element validated, not just the container (Sol r9 P1): malformed
  // SUCCESSFUL backend output was the round-8 failure model, and a container
  // check alone still published `{"panes":[null]}` as a healthy inventory —
  // after which every sessionExistsCached executed `pane.label` and THREW
  // instead of returning the refusal-safe 503. One invalid element rejects
  // the whole snapshot into the failure backoff: a list herdr half-mangled
  // is not evidence about any pane in it.
  return panes.every(isPaneShaped) ? (panes as HerdrPane[]) : null
}

/**
 * One pane element the strict parser will admit: a non-null object carrying
 * the identity admission consumes — `pane_id` a non-empty string, `label` a
 * string, null, or absent (an unlabelled pane is a real state; a number or
 * object where the label should be is corruption).
 */
function isPaneShaped(value: unknown): value is HerdrPane {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const pane = value as Record<string, unknown>
  if (typeof pane.pane_id !== 'string' || pane.pane_id.length === 0) return false
  if (pane.label !== undefined && pane.label !== null && typeof pane.label !== 'string') {
    return false
  }
  return true
}

/**
 * herdr scroll -> Cookrew scroll.
 *
 * `max_offset_from_bottom` is the scrollback depth, and it RISES with the
 * session (measured: 0 -> 18 -> 59 -> 100 -> 141 across four output bursts).
 * That makes it the faithful stand-in for tmux's history_size, which is what
 * checkpoint ordering anchors on.
 *
 * `revision` is NOT that counter, despite looking like one: it stayed at 1
 * across all four bursts. It versions pane metadata, not output. Using it for
 * ordering would have reintroduced the degenerate-scrollLine bug in a new
 * disguise, so it is deliberately unused.
 *
 * `offset_from_bottom` is 0 for a live pane. tmux reports null when the pane is
 * not being browsed, and callers treat null as "live", so 0 maps to null rather
 * than to 0 — herdr has no copy-mode, so "at the bottom but browsing" (tmux's
 * literal 0) is a state that cannot occur here.
 */
export function toScrollState(pane: HerdrPane | null): ScrollState {
  const scroll = pane?.scroll
  if (!scroll) return { scrollRow: null, historySize: null }
  const offset = scroll.offset_from_bottom
  const max = scroll.max_offset_from_bottom
  return {
    scrollRow: typeof offset === 'number' && offset > 0 ? offset : null,
    historySize: typeof max === 'number' ? max : null
  }
}

const positivePid = (value: unknown): number | null =>
  typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : null

/**
 * The agent's pid from herdr's `pane process-info`: the foreground process
 * group's leader, else the shell, else the first foreground process.
 */
export function agentPidOf(info: unknown): number | null {
  if (!info || typeof info !== 'object') return null
  const facts = info as { foreground_process_group_id?: unknown; shell_pid?: unknown; foreground_processes?: { pid?: unknown }[] }
  return (
    positivePid(facts.foreground_process_group_id) ??
    positivePid(facts.shell_pid) ??
    positivePid(facts.foreground_processes?.[0]?.pid)
  )
}

/** Discard the terminal's pending input; a no-op without a tty or without perl. */
const FLUSH_TYPEAHEAD = `perl -MPOSIX -e 'tcflush(0, TCIFLUSH)' 2>/dev/null`

/**
 * The boot script's contents.
 *
 * herdr DOES accept a real env map on `pane split`, which would make the
 * exports unnecessary — but only for panes Cookrew creates. An ADOPTED pane
 * (the workspace's root pane) already exists with the server's environment, and
 * no split option can retrofit it. Exporting here makes one boot path correct
 * for both.
 *
 * The `exec` is load-bearing: it replaces the pane's shell with the agent, so
 * the pane pid IS the agent pid — which is how codex rollouts are bound by
 * lsof. The single quotes are the same containment tmux's boot script uses.
 *
 * The typeahead flush is the backstop for bootIntoPane's retypes (2026-11-01:
 * an agent's first message was its own boot line, twice). A shell slow in its
 * rc init holds every typed line in the terminal; it runs the first, which
 * execs this script, and whatever is still queued would be the agent's first
 * input. Dropping it here, before the exec, means no boot line ever reaches an
 * agent, whatever the shell took.
 */
export function bootCommand(spec: AttachSpec): string {
  const inner = commandWithArgs(spec)
  return [
    // The CARD's directory, first. An adopted pane keeps whatever directory
    // it had, and `pane split --cwd` only helps panes Cookrew creates — the
    // same reason the env is exported below. Claude files its transcript by
    // launch directory, so an agent started elsewhere is one whose session
    // file Cookrew looks for in the wrong place (2026-11-04: eight GOAT Team
    // agents, every --no-wait ask to them interrupted at 60 s). A cd that
    // fails ends the boot: the launch check catches a missing folder first, and
    // a husk it could not catch must not start an agent in whatever folder its
    // pane had, with its permissions bypassed.
    `cd ${posixQuote(spec.cwd)} || exit 1`,
    `export TERM_PROGRAM=Cookrew`,
    `export COOKREW_TERMINAL_ID='${spec.terminalId}'`,
    `export COOKREW_SOCKET='${spec.socketPath}'`,
    // path.posix for the same reason the tmux boot script uses it: this string
    // is read by the pane's POSIX shell, so backslashes would be escapes.
    `export COOKREW_CLI='${path.posix.join(spec.cliDir, 'cookrew')}'`,
    `export PATH='${spec.path}'`,
    ...Object.entries(TEST_WORKER_CAPS).map(([key, value]) => `export ${key}='${value}'`),
    ...routeExports(spec),
    FLUSH_TYPEAHEAD,
    `exec ${inner}`
  ].join('; ')
}

/** One POSIX shell word: single-quoted, an embedded quote closed, escaped and reopened. */
function posixQuote(text: string): string {
  return `'${text.replace(/'/g, `'\\''`)}'`
}

/** Env every Cookrew pane needs, as herdr `--env KEY=VALUE` arguments — the route's too. */
export function envArgs(spec: AttachSpec): string[] {
  return [
    ['TERM_PROGRAM', 'Cookrew'],
    ['COOKREW_TERMINAL_ID', spec.terminalId],
    ['COOKREW_SOCKET', spec.socketPath],
    // path.posix for the same reason the tmux boot script uses it: this is a
    // value the pane's POSIX shell will see, not a host filesystem path.
    ['COOKREW_CLI', path.posix.join(spec.cliDir, 'cookrew')],
    ['PATH', spec.path],
    ...Object.entries(TEST_WORKER_CAPS),
    ...Object.entries(spec.env ?? {})
  ].flatMap(([key, value]) => ['--env', `${key}=${value}`])
}

/**
 * A runner that points every `herdr` invocation at COOKREW's session.
 *
 * The env is baked into the RUNNER rather than added as a CommandRunner
 * parameter on purpose: only this backend needs it, and widening the shared
 * interface would make every tmux call site carry an argument it can never use.
 * This is the same isolation tmux gets from `-L cookrew` — without it, Cookrew
 * would create panes in whatever herdr session the user happens to be running.
 */
export function createHerdrRunner(env: NodeJS.ProcessEnv): CommandRunner {
  const run = (file: string, args: string[]): string =>
    execFileSync(file, args, {
      encoding: 'utf8',
      // The transient classifier needs the CLI's error text. Ignoring stderr
      // made os error 35 indistinguishable from a dead server.
      stdio: ['ignore', 'pipe', 'pipe'],
      env
    })

  return {
    run: (file, args) =>
      retrySafeHerdrCommand(args)
        ? runWithHerdrRetry(() => run(file, args))
        : run(file, args),
    runQuiet: (file, args) => {
      try {
        execFileSync(file, args, { stdio: 'ignore', env })
      } catch {
        // Best effort by contract — see CommandRunner.
      }
    },
    probe: (file, args) => {
      try {
        return runWithHerdrRetry(() => {
          const result = spawnSync(file, args, {
            stdio: ['ignore', 'ignore', 'pipe'],
            env
          })
          if (result.error) throw result.error
          if (result.status !== 0 && isTransientHerdrError({ stderr: result.stderr })) {
            throw Object.assign(new Error('transient herdr probe failure'), {
              stderr: result.stderr
            })
          }
          return result.status === 0
        })
      } catch {
        return false
      }
    }
  }
}

/**
 * A lost reply is ambiguous for a mutation: `pane split` or `send-text` may
 * already have landed, and repeating it can create a second pane or duplicate
 * input. Reads are side-effect free, so only they use the connection retry.
 */
export function retrySafeHerdrCommand(args: readonly string[]): boolean {
  if (args[0] === '--version') return true
  if (args[0] === 'agent' && args[1] === 'get') return true
  if (args[0] === 'workspace' && args[1] === 'list') return true
  return (
    args[0] === 'pane' &&
    (args[1] === 'list' || args[1] === 'read' || args[1] === 'process-info')
  )
}

/**
 * The agent kind Cookrew reports for a pane.
 *
 * herdr's kinds (claude, codex, opencode, gemini, ...) are the same names the
 * agent binaries have, so the first token of the boot command is the answer
 * without a lookup table that would drift from the harness registry.
 */
export function agentKind(command: string): string {
  const first = command.trim().split(/\s+/)[0] ?? ''
  const base = first.split('/').pop() ?? ''
  return base.length > 0 ? base : 'shell'
}

/**
 * The kind Cookrew REPORTS to herdr for a pane: the harness's own herdr kind
 * (harness-catalog herdrKind) when the command runs a known harness, else the
 * binary. Kept apart from agentKind, which also names the PROCESS a live pane
 * must be running (paneRuns): a `qwen-pi` wrapper's process is `qwen-pi` but
 * herdr's detector is `pi`, and the two answers must not be confused.
 */
export function herdrAgentKind(command: string): string {
  const id = harnessOfCommand(command)
  return id ? HARNESS_CARDS[id].herdrKind : agentKind(command)
}

/** Where the pane a boot types into came from: made by this call, the server's idle starter, or already labelled. */
export type PaneOrigin = 'created' | 'adopted' | 'existing'

/** What a pane runs, as far as typing into it is concerned — see paneRuns. */
export type PaneRun = 'agent' | 'booting' | 'shell' | 'other' | 'unanswerable'

/** One pane's process witnesses: its root (`shell_pid` + ps argv) and herdr's foreground. */
export interface PaneProcesses {
  rootPid: number
  rootArgv: string
  /** herdr's `foreground_processes`, as received — every entry, not the first. */
  foreground: readonly unknown[]
  foregroundGroup: number | null
}

/**
 * Does one foreground process run an agent of this kind? By word, not by
 * substring: the kind is a short name (`pi` is one), and a substring match
 * would find it inside any path. A word is a path segment of argv, argv0 or
 * the process name, with a login dash and a binary suffix taken off, so
 * `claude`, `claude.exe`, `/opt/homebrew/bin/claude` and node running
 * `@anthropic-ai/claude-code/cli.js` are all claude.
 */
function runsAgent(process: Record<string, unknown>, kind: string): boolean {
  const argv = Array.isArray(process.argv) ? process.argv : []
  const words = [process.name, process.argv0, ...argv, ...String(process.cmdline ?? '').split(/\s+/)]
  return words.some((word) =>
    String(word ?? '')
      .split('/')
      .map((segment) => segment.replace(/^-/, '').replace(/\.(exe|js|cjs|mjs)$/, ''))
      .some((segment) => segment === kind || segment.startsWith(`${kind}-`))
  )
}

/** The text a foreground process shows, for finding the boot script in it. */
function processText(process: Record<string, unknown>): string {
  const argv = Array.isArray(process.argv) ? process.argv.join(' ') : ''
  return `${String(process.cmdline ?? '')} ${argv}`
}

/**
 * Classify a pane from its two process witnesses. Pure, so the decision that
 * licenses typing into a pane is tested on the measured shapes directly.
 */
export function classifyPaneRun(pane: PaneProcesses, expected: string, sessionName: string): PaneRun {
  const bootMark = `boot-${sessionName}.sh`
  if (pane.rootArgv.includes(expected)) return 'agent'
  if (pane.rootArgv.includes(bootMark)) return 'booting'
  const front = pane.foreground.filter(
    (entry): entry is Record<string, unknown> => typeof entry === 'object' && entry !== null
  )
  // The agent must LEAD the foreground group when herdr names the group: a
  // passing rc-init child (`eval "$(claude completion zsh)"`) is in front for
  // a moment but leads nothing, and taking it for a live agent would skip a
  // husk's recovery.
  const leads = (entry: Record<string, unknown>): boolean =>
    pane.foregroundGroup === null || entry.pid === pane.foregroundGroup
  if (front.some((entry) => leads(entry) && runsAgent(entry, expected))) return 'agent'
  if (front.some((entry) => processText(entry).includes(bootMark))) return 'booting'

  const words = pane.rootArgv.split(/\s+/)
  const head = (words[0] ?? '').split('/').pop()?.replace(/^-/, '') ?? ''
  if (!SHELL_NAMES.test(head) || words.length !== 1) return 'other'

  // A bare root is a bare PROMPT only with the shell itself alone in front.
  // An empty or unreadable foreground is no reading, and no reading is no
  // license to type.
  if (front.length === 0 || front.length !== pane.foreground.length) return 'other'
  if (pane.foregroundGroup !== null && pane.foregroundGroup !== pane.rootPid) return 'other'
  return front.every((entry) => entry.pid === pane.rootPid) ? 'shell' : 'other'
}

/**
 * The ASYNC CLI seam behind the admission-cache refresh and the delivery-leg
 * reads: run `herdr` with these args, resolve stdout, reject on any
 * spawn/exit/timeout failure. `signal` is the OWNERSHIP seam (Sol r11 P1):
 * the multiplexer links every call to its tracked-operation controller, and
 * a runner that honors it kills the child on abort — TERM first, KILL after
 * a bound — instead of leaving it to its own timeout. A pre-aborted signal
 * must refuse WITHOUT spawning.
 */
export type AsyncCliRunner = (
  args: string[],
  timeoutMs: number,
  signal?: AbortSignal
) => Promise<string>

/** How long an aborted async child gets to honor SIGTERM before SIGKILL —
 *  the same bound herdr-agent-wait's runCli uses, for the same reason. */
const ASYNC_ABORT_SIGKILL_AFTER_MS = 2000

/**
 * The default AsyncCliRunner: execFile with the wait handed to libuv, bounded
 * by a SIGKILL timeout so a hung `pane list` can neither latch the refresh's
 * single-flight forever nor let its successors amplify forks (Sol r7). The
 * child is unref'd — an admission probe must never hold the app open.
 *
 * Abort handling (Sol r11 P1): a pre-aborted signal rejects before the exec —
 * refusal cannot lose a spawn-to-kill race — and an abort while the child
 * runs SIGTERMs it now, SIGKILLs it after the bound. The promise settles
 * exactly once, from the child's own exit callback.
 */
export function createAsyncHerdrRunner(env: NodeJS.ProcessEnv): AsyncCliRunner {
  return (args, timeoutMs, signal) =>
    new Promise((resolve, reject) => {
      if (signal?.aborted) {
        reject(new Error('aborted before spawn — no child was started'))
        return
      }
      let killTimer: NodeJS.Timeout | null = null
      const onAbort = (): void => {
        child.kill('SIGTERM')
        killTimer = setTimeout(() => child.kill('SIGKILL'), ASYNC_ABORT_SIGKILL_AFTER_MS)
        killTimer.unref?.()
      }
      const child = execFile(
        'herdr',
        args,
        { encoding: 'utf8', env, timeout: timeoutMs, killSignal: 'SIGKILL' },
        (error, stdout) => {
          if (killTimer !== null) clearTimeout(killTimer)
          signal?.removeEventListener('abort', onAbort)
          if (error) reject(error)
          else resolve(typeof stdout === 'string' ? stdout : String(stdout))
        }
      )
      signal?.addEventListener('abort', onAbort, { once: true })
      child.unref?.()
    })
}

/**
 * What the backend asks and tells herdr beside the main thread: a question
 * goes over the server's socket (herdr-socket.ts) and everything else runs
 * the CLI, as does a question the socket left unanswered. Each is reported
 * to the health readout by the way it went. COOKREW_HERDR_SOCKET=0 keeps
 * every call with the CLI. `onChild` hears of every call that goes to a child
 * process, as it starts.
 */
export function createDefaultAsyncRunner(session: string, env: NodeJS.ProcessEnv, onChild?: () => void): AsyncCliRunner {
  const child = createAsyncHerdrRunner(env)
  const cli: AsyncCliRunner = async (args, timeoutMs, signal) => {
    const started = performance.now()
    onChild?.()
    try {
      return await child(args, timeoutMs, signal)
    } finally {
      answeredBy('child', 'herdr', args, performance.now() - started)
    }
  }
  if (env.COOKREW_HERDR_SOCKET === '0') return cli
  return createSocketHerdrRunner({
    socketPath: () => herdrSocketPath(session, env),
    fallback: cli,
    observe: (args, ms) => answeredBy('socket', 'herdr', args, ms)
  })
}

/**
 * Wait between polls instead of spinning.
 *
 * Every settle loop below probes herdr by SPAWNING ITS CLI — measured at ~9ms
 * per `herdr agent get`. Unthrottled, a 1s budget fires ~110 of those and the
 * 12s boot-verify budget ~1300, all against the one socket the long-lived
 * `agent attach` clients stream through. Those clients report a socket that
 * returns EAGAIN as a hard failure:
 *
 *     herdr: lost connection to server: Resource temporarily unavailable (os error 35)
 *
 * which is what a live pane showed during a workspace switch.
 *
 * Atomics.wait rather than a busy Date.now() spin: these callers are
 * synchronous by contract (attachSpawn hands argv back inline), so the sleep
 * has to be synchronous too, and this is the one form that does not burn the
 * main thread. Legal on Node's main thread; it would throw on a renderer's,
 * and none of this runs there.
 */
const SLEEP_LATCH = new Int32Array(new SharedArrayBuffer(4))

export function sleepSync(ms: number): void {
  if (ms > 0) Atomics.wait(SLEEP_LATCH, 0, 0, ms)
}

/**
 * Backoff schedule between herdr probes in the settle loops.
 *
 * Backoff rather than a flat gap, because the two cases want opposite things.
 * The common case resolves in tens of milliseconds and should not be slowed:
 * the first gap is short. The pathological case runs the whole budget out —
 * that is where the storm lives, and there a fixed 25ms gap would still fire
 * ~350 spawns across the 12s boot-verify budget. Doubling to a 100ms ceiling
 * makes that ~120, while the first few probes stay as prompt as before.
 */
const POLL_MIN_MS = 10
const POLL_MAX_MS = 100

/** The session names among these panes: an unlabelled pane is not Cookrew's. */
const labelsOf = (panes: readonly HerdrPane[]): string[] =>
  panes.map((pane) => pane.label).filter((label): label is string => typeof label === 'string' && label.length > 0)

export interface HerdrHostOptions {
  /**
   * Cookrew's herdr SESSION name — the isolation boundary, and tmux's
   * `-L cookrew`.
   *
   * It must be a session and not merely a socket path. `HERDR_SOCKET_PATH`
   * alone moves the socket but NOT the state directory: a server started that
   * way came up holding the user's own workspace and panes, which Cookrew
   * would then have adopted and renamed. `HERDR_SESSION` gives a private
   * directory and a private socket, and its pane list starts empty.
   */
  session: string
  /** Cookrew's herdr config — the chrome-off one that makes attach transparent. */
  configPath: string
  runner?: CommandRunner
  /**
   * The async refresh behind the admission cache (Sol r8 P1), and every other
   * call beside the main thread. Defaults to createDefaultAsyncRunner: a
   * question over herdr's socket, anything else a bounded execFile against
   * `herdr` with the sanitized env. Injectable so tests can drive malformed stdout,
   * error envelopes, timeouts, fast failures and recovery through the REAL
   * publish/backoff logic — the previous hard-coded execFile made that path
   * untestable, which is how a malformed exit-0 response came to publish as
   * a successful empty inventory.
   */
  asyncRunner?: AsyncCliRunner
  /** What a background boot runs that is not herdr (ps). Injectable for tests. */
  exec?: AsyncExec
  /** A background boot's wait between probes. Injectable for tests. */
  pause?: (ms: number) => Promise<void>
  /**
   * Start Cookrew's herdr server. Injected so the backend is testable without
   * spawning a daemon, and so the wait strategy lives in one place.
   */
  startServer?: () => void
  /** Overridable for tests; real waits are a poll against the socket. */
  waitForServerMs?: number
  /** Gap between settle-loop probes. Injected so tests can assert throttling. */
  sleep?: (ms: number) => void
  /**
   * How long to let a just-started server restore panes from disk, and a
   * just-restored pane spawn its shell, before acting on their absence.
   * Overridable so tests do not busy-wait the real grace.
   */
  settleMs?: number
  /** Is this folder certainly gone? A husk's boot is refused then. Absent: nothing is. */
  folderGone?: (dir: string) => boolean
}

export interface HerdrServerSpawnSpec {
  file: string
  args: string[]
}

/** Process launch that gives a long-lived server enough descriptor headroom. */
export function herdrServerSpawnSpec(platform = process.platform): HerdrServerSpawnSpec {
  if (platform === 'win32') return { file: 'herdr', args: ['server'] }
  return {
    file: '/bin/sh',
    args: ['-c', 'ulimit -n 4096 2>/dev/null || true; exec "$0" server', 'herdr']
  }
}

/**
 * Start a detached `herdr server` on Cookrew's socket.
 *
 * `detached` + `unref` is the point: the server has to OUTLIVE Cookrew, because
 * outliving Cookrew is the entire feature. A child that dies with the app would
 * make `persistsAcrossRestart` a lie.
 *
 * On macOS detaching is not enough: a server this process spawns is ended with
 * the app by LaunchServices, so launchd starts it (herdr-server-launchd.ts).
 * The direct spawn stays for every other platform, and for a launchd that does
 * not take the job.
 */
export function spawnHerdrServer(env: NodeJS.ProcessEnv): void {
  // A Finder-launched macOS app can inherit a 256-descriptor soft limit. Each
  // herdr pane permanently owns one PTY plus two pipes, so a 44-pane workspace
  // consumes 132 descriptors before attach/status/API sockets. Raise the child
  // limit while staying below the ordinary macOS hard limit; if the host does
  // not permit it, retain its existing limit and still start normally.
  const spec = herdrServerSpawnSpec()
  if (startHerdrServerUnderLaunchd(env.HERDR_SESSION ?? HERDR_SESSION, spec, env)) return
  const child = spawn(spec.file, spec.args, { detached: true, stdio: 'ignore', env })
  child.unref()
}

/**
 * One tracked async herdr operation (Sol r11 P1): the controller that kills
 * its child, and a promise that settles when the operation — child, retries,
 * promise chain — is genuinely over. What cancelAllHerdrOperations drains.
 */
interface TrackedOp {
  abort: AbortController
  settled: Promise<void>
}

/** What a boot says along its way, and asks (multiplexer.ts · AttachWatch), plus which pane it made its own. */
interface BootWatch extends AttachWatch {
  took?: (paneId: string, origin: PaneOrigin) => void
}

/** One prepareAttach in flight. */
interface AttachOp {
  /** The session was ended meanwhile (killSession): the boot stops before its next step. */
  cancelled: boolean
  /** The pane this boot made or took over; its to close when it is cancelled. */
  pane: string | null
  /** Settles when the boot is over, whichever way, its own pane closed if it had to be. */
  done: Promise<void>
}

/**
 * How long one step of a background boot may take before herdr counts as
 * silent. The calls are 7-30 ms; this is two orders past the worst a loaded
 * Mac showed, and its only job is that a wedged server ends a boot (which
 * the card can say) where it used to freeze the whole app for good.
 */
export const BOOT_STEP_MS = 30_000

/** How long one herdr call of a workspace's telling may take (reportWorkspace): nobody waits for it. */
const WORKSPACE_TELL_MS = 3_000

/** What Cookrew's one herdr workspace is told to wear (reportWorkspace). */
type WorkspaceBinding = { label: string; tokens: Record<string, string> }

/**
 * herdr children the background boots run at one time, all of them together.
 * A boot that waits runs one, and a workspace's worth of boots side by side
 * would run sixty: unthrottled probes against herdr's one socket are what made
 * its attach clients report EAGAIN and drop (see sleepSync). Two keeps the
 * socket where it was and still halves the wait.
 */
export const BOOT_CHILDREN_AT_ONCE = 2

/**
 * herdr did not come back from one step of a background boot. Nobody's
 * answer: the boot ends with it, and no step is allowed to read it as "no"
 * (a listing that never returned is not an empty fleet, a create that never
 * returned may have created).
 */
export class HerdrSilent extends Error {
  constructor(args: readonly string[]) {
    super(`herdr did not answer '${args.slice(0, 2).join(' ')}' within ${BOOT_STEP_MS / 1000} s`)
    this.name = 'HerdrSilent'
  }
}

/** Any command's stdout, beside the main thread; rejects when it fails or outlives `timeoutMs`. */
export type AsyncExec = (file: string, args: string[], timeoutMs: number) => Promise<string>

function createAsyncExec(env: NodeJS.ProcessEnv): AsyncExec {
  return (file, args, timeoutMs) =>
    new Promise((resolve, reject) => {
      const child = execFile(file, args, { encoding: 'utf8', env, timeout: timeoutMs, killSignal: 'SIGKILL' }, (error, stdout) => {
        if (error) reject(error)
        else resolve(typeof stdout === 'string' ? stdout : String(stdout))
      })
      child.unref?.()
    })
}

const pauseFor = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms).unref?.()
  })

export class HerdrHostMultiplexer implements Multiplexer {
  readonly id = 'herdr'

  readonly capabilities: MultiplexerCapabilities = {
    // MEASURED, not assumed — see the header. `agent attach` against a
    // chrome-free config echoes at 27ms and leaks neither chrome nor other
    // panes.
    attach: true,
    // Protocol 19 has no pane search: there is no copy-mode to drive and no
    // scroll-to-match method. Declared false so the UI hides the affordance
    // instead of silently no-opping. This is the one capability tmux has and
    // herdr does not.
    copyModeSearch: false,
    // MEASURED: the attach client requests mouse tracking and scrolls the
    // pane 3 lines per SGR wheel notch; Escape returns to live. PtySession
    // uses this to deliver checkpoint jumps without a copy-mode.
    wheelScrollback: true,
    // scroll.max_offset_from_bottom rises with the session (measured).
    monotonicHistory: true,
    // MEASURED: the session outlived its client being killed.
    persistsAcrossRestart: true,
    // herdr tracks agent lifecycle for the panes it hosts, so "has the agent
    // finished?" is asked rather than inferred from output silence.
    agentLifecycle: true
  }

  private readonly runner: CommandRunner
  private readonly asyncRunner: AsyncCliRunner
  private readonly exec: AsyncExec
  private readonly pause: (ms: number) => Promise<void>
  private readonly session: string
  private readonly configPath: string
  private readonly startServer: () => void
  private readonly waitForServerMs: number
  private readonly settleMs: number
  private readonly folderGone: (dir: string) => boolean
  private readonly sleep: (ms: number) => void
  private probed: boolean | null = null
  private serverUp = false
  /** One immutable pane-list snapshot while a synchronous attach burst runs. */
  private attachSnapshot: HerdrPane[] | null = null
  /**
   * Every async herdr operation this backend currently owns (Sol r11 P1):
   * captures, deep captures, admission refreshes, registry resolutions,
   * transcript-binding reports, and the submit/prompt/wait legs. Before this
   * registry existed, interruptAll/retireAll/cancelAllAsks could not abort or
   * await these children — a 5-second pane read or a report retry admitted
   * before teardown survived the final app.quit and ran against stale state.
   */
  private readonly liveOps = new Set<TrackedOp>()
  /**
   * The shutdown latch: once cancelAllHerdrOperations has run, no new child
   * may spawn through this backend. Late callers get the refusals they
   * already classify — 'failed', false, null — never an unowned process.
   */
  private opsClosed = false
  /** When a boot line last went into each session's pane — see lastBootAt. */
  private readonly bootTimes = new Map<string, number>()
  /** Background boots in flight, by session name (prepareAttach). */
  private readonly attaching = new Map<string, AttachOp>()
  /** The end of the line for the one-at-a-time part of a background boot (herdr-steps.ts · enter). */
  private bootLine: Promise<void> = Promise.resolve()
  /** Background boots so far: the older boot's child goes first (bootChild). */
  private bootCount = 0
  private bootChildren = 0
  private readonly bootWaiting: Array<{ boot: number; go: () => void }> = []
  /** What the herdr workspace wears is told beside the main thread, the newest words last (reportWorkspace). */
  private readonly tellWorkspace = newestTold((info: WorkspaceBinding) => this.tellWorkspaceOnce(info))

  constructor(options: HerdrHostOptions) {
    // Sanitized: the server is every pane's PARENT, so whatever launched
    // Cookrew leaks straight into every agent through it — measured as the
    // transcript-saving freeze (see sanitizeAgentEnv).
    const env = sanitizeAgentEnv({
      ...process.env,
      HERDR_SESSION: options.session,
      HERDR_CONFIG_PATH: options.configPath
    })
    this.session = options.session
    this.configPath = options.configPath
    this.runner = observedRunner(options.runner ?? createHerdrRunner(env))
    this.asyncRunner = options.asyncRunner ?? createDefaultAsyncRunner(options.session, env)
    this.exec = options.exec ?? createAsyncExec(env)
    this.pause = options.pause ?? pauseFor
    this.startServer = options.startServer ?? (() => spawnHerdrServer(env))
    this.waitForServerMs = options.waitForServerMs ?? 5000
    this.folderGone = options.folderGone ?? (() => false)
    this.settleMs = options.settleMs ?? 2000
    this.sleep = options.sleep ?? sleepSync
  }

  /**
   * Cookrew's herdr server, started on demand.
   *
   * `herdr --version` succeeds whether or not a server is running, so probing
   * the binary is NOT enough: without this, Cookrew would happily select herdr
   * as its host and then fail to create a single pane. The wait is a busy poll
   * because the interface is synchronous and this runs once per app launch.
   */
  private *ensureServerSteps(): Steps<boolean> {
    if (this.serverUp) return true
    if (yield* probe(['pane', 'list'])) {
      this.serverUp = true
      return true
    }
    this.startServer()
    const deadline = Date.now() + this.waitForServerMs
    while (Date.now() < deadline) {
      if (yield* probe(['pane', 'list'])) {
        this.serverUp = true
        yield* this.waitForRestoreSteps()
        return true
      }
    }
    return false
  }

  private ensureServer(): boolean {
    return this.blocking(this.ensureServerSteps())
  }

  /**
   * Let a just-started server finish restoring panes before anyone looks.
   *
   * A look that finds no panes yet would have Cookrew create a SECOND pane
   * wearing the label the restored original is about to come back with. So an
   * empty list is asked again, for settleMs at most: a genuinely new session has
   * none to restore. Each probe is a process spawn, so this loop is
   * self-throttling rather than hot.
   *
   * It stops at the first pane. This was written (17d3997ba) for a herdr that
   * answered an empty list before it had replayed the session. Measured
   * 2026-12-25 on 0.9.5-preview.2026-12-05, macOS: 12 restarts (6 killed, 6
   * stopped) of 40 and 80 idle shells in one workspace, asked without pause,
   * gave the whole list in the first answer every time. The labels were read in
   * the 80-pane rounds only, and all had come back. Not tried: panes with agents
   * running, several workspaces, a session file cut short, Linux, Windows.
   */
  private *waitForRestoreSteps(): Steps<void> {
    const deadline = Date.now() + this.settleMs
    const gap = pollGaps(POLL_MIN_MS, POLL_MAX_MS)
    while (Date.now() < deadline) {
      if ((yield* this.panesSteps()).length > 0) return
      yield* sleep(gap())
    }
  }

  /**
   * Watch the server and restart it when it dies.
   *
   * tmux never needed this: its server has two decades of hardening and dies
   * only when told to. herdr's shut itself down four times in one day
   * (measured — "server shutdown initiated" with live clients attached and no
   * stop request logged), and every death kills every agent. Cookrew cannot
   * make the server durable, but it can make the OUTAGE short: with the
   * server back up, the husk-recovery path reboots each agent with --resume
   * the moment its terminal respawns, instead of every terminal staying dead
   * until the next full app launch.
   *
   * The timer unrefs so it never holds the app open.
   *
   * `onDeath` fires the moment the death is DETECTED — before the restart is
   * attempted and independent of whether it succeeds — because the two are
   * different facts: every open dispatch was riding the server that died, and
   * a restarted server does not resume the turns the dead one dropped. The
   * dispatch service uses this to interrupt (never fail) its open records.
   */
  startSupervisor(intervalMs = 15_000, onDeath?: (why: string) => void): NodeJS.Timeout {
    let checking = false
    const check = async (): Promise<void> => {
      if (await this.answersAsync()) return
      // One failed read is not a death (a loaded Mac cuts a child at 3 s): asked again, waiting for it.
      if (this.opsClosed || this.serverRunning()) return
      this.serverUp = false
      try {
        onDeath?.('herdr server died')
      } catch (error) {
        console.error('herdr onDeath handler threw:', error)
      }
      try {
        this.ensureServer()
        console.error('herdr server died and was restarted by the supervisor')
      } catch (error) {
        console.error('herdr server died and could not be restarted:', error)
      }
    }
    const timer = setInterval(() => {
      if (checking) return
      checking = true
      void check().finally(() => {
        checking = false
      })
    }, intervalMs)
    timer.unref?.()
    return timer
  }

  /**
   * Public liveness answer for callers that must CLASSIFY a failure rather
   * than recover from one: a promptAgent rejection over a dead server is an
   * interruption, not a delivery failure. Same probe the supervisor trusts.
   */
  serverAlive(): boolean {
    return this.serverRunning()
  }

  /**
   * Re-establish the path needed by a replacement `agent attach` client.
   *
   * A transient EAGAIN normally leaves the server and pane alive; the probe
   * succeeds and ensureSession only refreshes herdr's runtime-only agent
   * registration. If the server really died, invalidate the optimistic
   * `serverUp` latch so ensureSession starts it and restores/reboots the pane.
   * Restarting a healthy server would kill every hosted agent, so liveness is
   * checked first rather than treating every dropped client as server death.
   */
  private *recoverAttachSteps(spec: AttachSpec, on: BootWatch = {}): Steps<void> {
    this.serverUp = yield* probe(['pane', 'list'])
    yield* this.ensureSessionSteps(spec, on)
  }

  recoverAttach(spec: AttachSpec): void {
    this.blocking(this.recoverAttachSteps(spec))
  }

  /**
   * Agents mid-turn in its panes, by herdr's own agent_status; null when the
   * listing cannot be read. What a stop of the server would cut short
   * (herdr-stale-recovery.ts).
   */
  async workingAgents(): Promise<number | null> {
    try {
      const panes = parsePaneListStrict(await this.runAsync(['pane', 'list'], 3000))
      return panes === null ? null : panes.filter((pane) => pane.agent_status === 'working').length
    } catch {
      return null
    }
  }

  /**
   * Stop the server, so the supervisor starts it again from THIS process: in
   * this login, when the old one outlived an earlier login. Every pane ends;
   * each agent resumes its session the next time it is reached (ensureSession).
   */
  stopServer(): void {
    this.quiet(['server', 'stop'])
  }

  /**
   * Liveness, probed with a command that actually needs the server.
   *
   * NOT `herdr status server`: it exits 0 and prints "status: not running" when
   * there is no server, so probing it reports success for a dead socket and
   * Cookrew then tries to create panes on nothing. `pane list` exits 1, which
   * is the difference between a check and a check that means something.
   */
  private serverRunning(): boolean {
    return this.runner.probe('herdr', ['pane', 'list'])
  }

  /** serverRunning off the main thread: what a timer asks of a server that is nearly always up. */
  private async answersAsync(): Promise<boolean> {
    try {
      await this.runAsync(['pane', 'list'], 3000)
      return true
    } catch {
      return false
    }
  }

  available(): boolean {
    if (this.probed === null) this.probed = this.runner.probe('herdr', ['--version'])
    return this.probed
  }

  private herdr(args: string[]): string {
    return this.runner.run('herdr', args)
  }

  private quiet(args: string[]): void {
    this.runner.runQuiet('herdr', args)
  }

  /** Run steps to their end, waiting for each on this thread: the interface every backend has. */
  private blocking<T>(steps: Steps<T>): T {
    return runSteps(steps, (step) => {
      switch (step.kind) {
        case 'herdr':
          return this.herdr(step.args)
        case 'quiet':
          return this.quiet(step.args)
        case 'run':
          return this.runner.run(step.file, step.args)
        case 'probe':
          return this.runner.probe('herdr', step.args)
        case 'sleep':
          return this.sleep(step.ms)
        default:
          return undefined // enter, leave: nothing runs beside a caller that waits
      }
    })
  }

  /**
   * The same steps beside the main thread. `release` gives up the
   * one-at-a-time part if the steps ended inside it.
   */
  private beside(boot: number): { perform: (step: Step) => Promise<unknown>; release: () => void } {
    let open: (() => void) | null = null
    const release = (): void => {
      open?.()
      open = null
    }
    const perform = async (step: Step): Promise<unknown> => {
      switch (step.kind) {
        case 'enter': {
          if (open !== null) return undefined
          const ahead = this.bootLine
          let mine: () => void = () => undefined
          this.bootLine = new Promise<void>((resolve) => {
            mine = resolve
          })
          await ahead
          open = mine
          return undefined
        }
        case 'leave':
          return release()
        case 'sleep':
          return this.pause(step.ms)
        case 'run':
          return this.bootChild(boot, () => this.exec(step.file, step.args, BOOT_STEP_MS))
        case 'herdr':
          return this.herdrBeside(boot, step.args)
        case 'quiet':
          try {
            await this.bootChild(boot, () => this.herdrOnce(step.args))
          } catch (error) {
            if (error instanceof HerdrSilent) throw error
          }
          return undefined
        case 'probe':
          try {
            await this.herdrBeside(boot, step.args)
            return true
          } catch (error) {
            if (error instanceof HerdrSilent) throw error
            return false
          }
      }
    }
    return { perform, release }
  }

  /**
   * One child of a background boot, when its turn comes: BOOT_CHILDREN_AT_ONCE
   * run, and of those waiting the OLDEST boot's goes next, so the cards that
   * were asked for first come up first, as they did one after the other. A
   * boot waiting on a shell (a sleep step) holds no place.
   */
  private async bootChild<T>(boot: number, run: () => Promise<T>): Promise<T> {
    if (this.bootChildren >= BOOT_CHILDREN_AT_ONCE) {
      await new Promise<void>((go) => {
        this.bootWaiting.push({ boot, go })
      })
    } else {
      this.bootChildren += 1
    }
    try {
      return await run()
    } finally {
      // The place goes straight to the oldest boot waiting, or is given back.
      const next = this.bootWaiting.reduce<number>((oldest, waiter, at) => (oldest === -1 || waiter.boot < this.bootWaiting[oldest].boot ? at : oldest), -1)
      if (next === -1) this.bootChildren -= 1
      else this.bootWaiting.splice(next, 1)[0].go()
    }
  }

  /** this.herdr() beside the main thread, with the same second tries at a transient refusal (herdr-retry.ts). */
  private async herdrBeside(boot: number, args: string[]): Promise<string> {
    const tries = retrySafeHerdrCommand(args) ? 4 : 1
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await this.bootChild(boot, () => this.herdrOnce(args))
      } catch (error) {
        if (attempt === tries - 1 || error instanceof HerdrSilent || !isTransientHerdrError(error)) throw error
        await this.pause(25 * (attempt + 1))
      }
    }
  }

  /** One herdr call of a background boot: its answer, its failure, or HerdrSilent at BOOT_STEP_MS. */
  private async herdrOnce(args: string[]): Promise<string> {
    const giveUp = new AbortController()
    let timer: NodeJS.Timeout | null = null
    const silent = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        giveUp.abort()
        reject(new HerdrSilent(args))
      }, BOOT_STEP_MS)
      timer.unref?.()
    })
    const call = this.runAsync(args, BOOT_STEP_MS + ASYNC_ABORT_SIGKILL_AFTER_MS, giveUp.signal)
    // A child that ends after the race is nobody's to hear.
    call.catch(() => undefined)
    try {
      return await Promise.race([call, silent])
    } finally {
      if (timer !== null) clearTimeout(timer)
    }
  }

  /**
   * ensureSession (or recoverAttach) and attachSpawn BESIDE THE MAIN THREAD:
   * the same steps in the same order (herdr-steps.ts), and what the attach
   * client is to be spawned with once the agent is known to be running or on
   * its way. Until this resolves nothing may be typed into the pane: the boot
   * line itself is typed, and words sent before it would be a shell's.
   *
   * One at a time per session: a second call waits for the first and then
   * finds its pane. Ending the session meanwhile (killSession,
   * closeSessionSoon) stops the boot before its next step and closes the pane
   * it made. Rejects with what ensureSession would have thrown, with
   * HerdrSilent when herdr stopped answering, with StepsStopped when stopped.
   */
  prepareAttach(spec: AttachSpec, watch: AttachWatch & { recovering?: boolean } = {}): Promise<AttachSpawn> {
    const name = spec.sessionName
    const before = this.attaching.get(name)
    const op: AttachOp = { cancelled: false, pane: null, done: Promise.resolve() }
    const on: BootWatch = {
      found: watch.found,
      card: watch.card,
      took: (paneId, origin) => {
        if (origin !== 'existing') op.pane = paneId
      }
    }
    const number = (this.bootCount += 1)
    const boot = (async (): Promise<AttachSpawn> => {
      if (before) await before.done
      const io = this.beside(number)
      try {
        return await runStepsAsync(this.prepareAttachSteps(spec, on, watch.recovering === true), io.perform, {
          stop: () => op.cancelled || this.opsClosed,
          fatal: (error) => error instanceof HerdrSilent
        })
      } catch (error) {
        if (op.cancelled && op.pane !== null) await this.closeOwnPane(op.pane)
        throw error
      } finally {
        io.release()
      }
    })()
    op.done = boot
      .then(
        () => this.publishBooted(number, name),
        () => undefined
      )
      .finally(() => {
        if (this.attaching.get(name) === op) this.attaching.delete(name)
      })
    this.attaching.set(name, op)
    return boot
  }

  /**
   * Whoever waited for a boot asks the CACHED inventory about its pane next (a
   * dispatch's native prompt, the transcript report): a pane the boot made is
   * read into it before they go on. One it only reattached is there already.
   */
  private async publishBooted(boot: number, name: string): Promise<void> {
    if (this.admissionCache?.panes.some((pane) => pane.label === name)) return
    try {
      await this.bootChild(boot, () => this.panesAsync())
    } catch {
      // The listing failed: the readers keep their own retries.
    }
  }

  private *prepareAttachSteps(spec: AttachSpec, on: BootWatch, recovering: boolean): Steps<AttachSpawn> {
    if (recovering) yield* this.recoverAttachSteps(spec, on)
    else yield* this.ensureSessionSteps(spec, on)
    return yield* this.attachSpawnSteps(spec)
  }

  /** Resolves once no background boot is typing into this session's pane. */
  async attachSettled(name: string): Promise<void> {
    for (let op = this.attaching.get(name); op; op = this.attaching.get(name)) await op.done
  }

  /** The session is being ended: a boot in flight for it stops before its next step. */
  private stopAttach(name: string): void {
    const op = this.attaching.get(name)
    if (op) op.cancelled = true
  }

  /** A stopped boot's own pane, closed. Best effort: killSession may have closed it by its label already. */
  private async closeOwnPane(id: string): Promise<void> {
    this.closingPanes.add(id)
    try {
      await this.asyncRunner(['pane', 'close', id], 5000)
    } catch {
      // Gone already, or herdr is: either way there is nothing left to close.
    } finally {
      this.forgetClosed(id)
    }
  }

  /** A pane herdr was told to close is out of the cached inventory, and no longer "closing". */
  private forgetClosed(id: string): void {
    // A listing read before the end still holds it.
    if (this.admissionCache) {
      this.admissionCache = { ...this.admissionCache, panes: this.admissionCache.panes.filter((pane) => pane.pane_id !== id) }
    }
    this.closingPanes.delete(id)
  }

  /**
   * Open one tracked operation (Sol r11 P1): a controller of our own, linked
   * to the caller's signal, registered in liveOps until close(). The linked
   * controller is the point — cancelAllHerdrOperations can fire it without
   * owning the caller's signal, and the caller's abort still reaches the
   * child through it. close() is idempotent by construction (Set.delete,
   * resolve-once promise) and MUST run in the operation's finally.
   */
  private openOp(caller?: AbortSignal): { signal: AbortSignal; close: () => void } {
    const abort = new AbortController()
    const onCallerAbort = (): void => abort.abort()
    caller?.addEventListener('abort', onCallerAbort, { once: true })
    let settle!: () => void
    const entry: TrackedOp = {
      abort,
      settled: new Promise<void>((resolve) => {
        settle = resolve
      })
    }
    this.liveOps.add(entry)
    return {
      signal: abort.signal,
      close: (): void => {
        caller?.removeEventListener('abort', onCallerAbort)
        this.liveOps.delete(entry)
        settle()
      }
    }
  }

  /**
   * Every asyncRunner child goes through here (Sol r11 P1): tracked, killable
   * and latched. A pre-aborted caller or a closed backend rejects WITHOUT
   * spawning — the callers' existing catch branches classify the rejection as
   * the refusal they already handle (backoff, null capture, 'failed').
   */
  private async runAsync(args: string[], timeoutMs: number, signal?: AbortSignal): Promise<string> {
    if (this.opsClosed) throw new Error('herdr operations are shut down')
    if (signal?.aborted) throw new Error('aborted before spawn — no child was started')
    const op = this.openOp(signal)
    try {
      return await this.asyncRunner(args, timeoutMs, op.signal)
    } finally {
      op.close()
    }
  }

  /**
   * Shutdown ownership for every async child this backend commissioned
   * (Sol r11 P1). Aborts each tracked operation's controller — the runner
   * TERMs its child now and KILLs it after the bound — then awaits their
   * settlement, capped at `capMs` so a wedged child cannot hold the quit
   * hostage (its SIGKILL escalation is already running; the cap only stops
   * the WAIT). Also latches the backend closed: an operation admitted after
   * this snapshot would be exactly the unowned child the registry exists to
   * prevent, so late callers are refused before any spawn. The conductor
   * awaits this in before-quit, before app.quit.
   */
  async cancelAllHerdrOperations(capMs: number): Promise<void> {
    this.opsClosed = true
    const open = [...this.liveOps]
    for (const op of open) op.abort.abort()
    if (open.length === 0) return
    await Promise.race([
      Promise.all(open.map((op) => op.settled)).then(() => undefined),
      sleepUnref(capMs)
    ])
  }

  /** Read every Cookrew pane from herdr, bypassing an attach-burst snapshot. */
  private readPanes(): HerdrPane[] {
    if (!this.available()) return []
    try {
      return parsePaneList(this.herdr(['pane', 'list']))
    } catch {
      // No server running is the ordinary "no sessions" case, not an error.
      return []
    }
  }

  /** Every Cookrew pane, stable across a synchronous workspace attach burst. */
  private panes(): HerdrPane[] {
    return this.open(this.attachSnapshot ?? this.readPanes())
  }

  /**
   * Panes closeSessionSoon has told herdr to close and herdr has not finished
   * with. To every question about what may be attached to, they are gone: an
   * agent woken in that moment gets a pane of its own instead of the one that
   * is about to end under it. Whoever must know a pane is DEAD asks the server
   * (sessionPresence, liveSessions), which does not look here.
   */
  private readonly closingPanes = new Set<string>()

  private open(panes: HerdrPane[]): HerdrPane[] {
    return this.closingPanes.size === 0 ? panes : panes.filter((pane) => !this.closingPanes.has(pane.pane_id))
  }

  /** readPanes, panes and paneFor as steps: what a boot asks, whichever way it runs. */
  private *readPanesSteps(): Steps<HerdrPane[]> {
    if (!this.available()) return []
    try {
      return parsePaneList(yield* herdr(['pane', 'list']))
    } catch {
      // No server running is the ordinary "no sessions" case, not an error.
      return []
    }
  }

  private *panesSteps(): Steps<HerdrPane[]> {
    return this.open(this.attachSnapshot ?? (yield* this.readPanesSteps()))
  }

  private *paneForSteps(name: string): Steps<HerdrPane | null> {
    return (yield* this.panesSteps()).find((pane) => pane.label === name) ?? null
  }

  /**
   * Bounded-staleness pane inventory for ADMISSION questions only (dispatch
   * acceptance asking "does this session exist?"). 500ms of staleness is the
   * freshness contract: a pane that died inside the window produces a
   * delivery failure moments later, which the engine already classifies —
   * while a fresh fork per concurrent POST serialized the main thread
   * (Sol r4, I6). Lifecycle decisions (create/kill/reattach) must NEVER read
   * this — they keep readPanes(), so nothing is created or killed from a
   * cached answer.
   */
  private admissionCache: { at: number; panes: HerdrPane[] } | null = null
  private admissionRefreshing = false
  /**
   * Spawn time of the listing the cache currently holds. Two listings can be
   * in flight at once (the admission refresher and the board probe's
   * listSessionsAsync), and children finish out of order under load; a
   * listing spawned EARLIER must never overwrite one spawned later, or a
   * pane created between them vanishes from admission for a freshness
   * window. Every writer goes through publishInventory.
   */
  private admissionSpawnedAt = 0
  /** Epoch ms before which no new refresh may start (failure backoff). */
  private admissionBackoffUntil = 0

  /**
   * Zero forks on the request path (Sol r5): an expired snapshot is SERVED
   * STALE while one async refresh runs behind it — the admission question
   * tolerates bounded staleness by contract (a pane that died in the window
   * becomes a classified delivery failure), and the alternative was one
   * synchronous CLI round trip blocking Electron main per expiry window.
   * Cold start is pre-warmed by startSupervisor; a truly cold call answers
   * from an empty inventory (refusal-safe: 503 unreachable, retryable)
   * rather than ever forking inline.
   */
  private refreshAdmissionCacheSoon(): void {
    // No synchronous probe here: available() forks. Cold-start coverage is
    // primeAdmissionCache at supervisor start; a truly cold admission serves
    // the empty inventory (retryable 503) while the async child answers.
    if (this.admissionRefreshing || Date.now() < this.admissionBackoffUntil) return
    this.admissionRefreshing = true
    const startedAt = Date.now()
    // GENUINELY async (Sol r6): a deferred synchronous fork still stalls the
    // main loop one turn later — the injectable runner (default: execFile
    // with a 3s SIGKILL bound) hands the wait to libuv and the snapshot
    // publishes on completion (single-flight). Admission keeps serving the
    // last snapshot meanwhile; a failed refresh keeps the stale one, which
    // the delivery leg's own revalidation covers. Tracked (Sol r11 P1): a
    // refresh in flight at shutdown is aborted and awaited like any child.
    this.runAsync(['pane', 'list'], 3000)
      .then((stdout) => {
        // STRICT (Sol r8 P1): only a well-formed pane_list publishes — zero
        // panes included. Malformed/error output takes the same backoff as a
        // failed child; publishing it as an empty inventory would de-admit
        // every live agent AND reset the backoff during the outage.
        const panes = parsePaneListStrict(stdout)
        if (panes === null) {
          this.admissionBackoffUntil = Date.now() + 5000
          return
        }
        this.publishInventory(startedAt, panes)
      })
      .catch(() => {
        // Failure publishes a backoff timestamp: fast-failing children must
        // not respawn once per admission during the very outage the cache
        // exists to degrade through.
        this.admissionBackoffUntil = Date.now() + 5000
      })
      .finally(() => {
        this.admissionRefreshing = false
      })
  }

  /**
   * The one writer of the admission inventory. Monotonic in spawn time: an
   * older listing landing after a newer one is dropped, so the cache can
   * only move forward. A publish is also a success, so it clears the
   * failure backoff whichever child earned it.
   */
  private publishInventory(startedAt: number, panes: HerdrPane[]): void {
    if (startedAt < this.admissionSpawnedAt) return
    this.admissionSpawnedAt = startedAt
    this.admissionCache = { at: Date.now(), panes }
    this.admissionBackoffUntil = 0
  }

  /**
   * Seed the inventory outside any request (boot / supervisor start).
   *
   * Async-safe (Sol r8 P1): this must NOT call the synchronous readPanes — it
   * runs on Electron's main thread at boot, and a wedged herdr CLI would
   * freeze app launch indefinitely (neither the sync runner nor the probe has
   * a timeout). It fires the same bounded single-flight refresh instead,
   * fire-and-forget; until that publishes, the cold window serves the empty
   * inventory, which admission classifies as a retryable refusal (503
   * unreachable) rather than a hard failure.
   */
  primeAdmissionCache(): void {
    this.refreshAdmissionCacheSoon()
  }

  sessionExistsCached(name: string): boolean {
    if (this.attachSnapshot) return this.sessionExists(name)
    if (!this.admissionCache || Date.now() - this.admissionCache.at > ADMISSION_FRESH_MS) {
      this.refreshAdmissionCacheSoon()
    }
    return this.open(this.admissionCache?.panes ?? []).some((pane) => pane.label === name)
  }

  /**
   * Pane RESOLUTION from the cached inventory — never a synchronous fork
   * (Sol r10 P1). The DELIVERY paths (submitAgent/promptAgent, the async
   * captures, the transcript-binding report) used to resolve their pane via
   * paneFor → panes → readPanes, which forks the CLI inline on Electron main
   * for every cache miss; concurrent dispatches serialized a per-agent spawn
   * chain there, against A5's one-inventory rule.
   *
   * Stale-serve, exactly as sessionExistsCached: an expired snapshot answers
   * while one async refresh runs behind it — the id↔label binding is far more
   * stable than existence, and a pane that died inside the window becomes a
   * classified delivery failure moments later. Only a truly COLD cache
   * misses: the refresh is kicked and null is returned, so the caller reports
   * an honest retryable failure. THE TRADEOFF, STATED: a cold cache turns
   * into one classified retryable failure ('failed' / null — the engine
   * already classifies honest delivery failures and retries via sweep and
   * landing checks) instead of a main-thread stall. Lifecycle decisions
   * (create/kill/reattach) must NEVER read this — they keep readPanes(), so
   * nothing is created or killed from a cached answer.
   */
  private paneFromInventory(name: string): HerdrPane | null {
    if (this.attachSnapshot) {
      return this.open(this.attachSnapshot).find((pane) => pane.label === name) ?? null
    }
    if (!this.admissionCache || Date.now() - this.admissionCache.at > ADMISSION_FRESH_MS) {
      this.refreshAdmissionCacheSoon()
    }
    return this.open(this.admissionCache?.panes ?? []).find((pane) => pane.label === name) ?? null
  }

  /**
   * Share one global pane snapshot across a serial workspace reattach.
   * Herdr already returns every pane in one response; this avoids forking a
   * CLI to ask the same global question at each per-terminal lookup.
   */
  beginAttachBatch(): void {
    if (this.attachSnapshot) return
    if (!this.available() || !this.ensureServer()) return
    this.attachSnapshot = this.readPanes()
  }

  endAttachBatch(): void {
    this.attachSnapshot = null
  }

  /** Make a pane created during a batch visible to later attach steps. */
  private rememberPane(pane: HerdrPane): void {
    if (!this.attachSnapshot) return
    const index = this.attachSnapshot.findIndex((candidate) => candidate.pane_id === pane.pane_id)
    if (index === -1) this.attachSnapshot.push(pane)
    else this.attachSnapshot[index] = pane
  }

  /** A pane of the batch's listing reads, from here on, as what it was just told (reportPaneCardToSteps). */
  private rememberTold(pane: HerdrPane): void {
    if (!this.attachSnapshot) return
    this.attachSnapshot = this.attachSnapshot.map((candidate) => (candidate.pane_id === pane.pane_id ? pane : candidate))
  }

  private paneFor(name: string): HerdrPane | null {
    return this.panes().find((pane) => pane.label === name) ?? null
  }

  sessionExists(name: string): boolean {
    return this.paneFor(name) !== null
  }

  /**
   * readPanes answers [] for a listing that failed, which is right for "what
   * can I show" and wrong for "is it dead". Always a fresh read: a kill is
   * verified against the server, never a snapshot.
   */
  sessionPresence(name: string): boolean | null {
    if (!this.available()) return false
    try {
      const panes = parsePaneListStrict(this.herdr(['pane', 'list']))
      return panes === null ? null : panes.some((pane) => pane.label === name)
    } catch {
      return null
    }
  }

  /**
   * A fresh listing off the main thread, for a close polling until a pane is
   * gone. A server that is not running holds no panes (herdr keeps layout, not
   * processes), which is an answer; any other failure rejects.
   */
  async liveSessions(): Promise<ReadonlySet<string>> {
    if (!this.available()) return new Set()
    let raw: string
    try {
      raw = await this.runAsync(['pane', 'list'], 3000)
    } catch (error) {
      if (/server_not_running/.test(String(error))) return new Set()
      throw error
    }
    const panes = parsePaneListStrict(raw)
    if (panes === null) throw new Error('herdr pane list was malformed')
    return new Set(panes.map((pane) => pane.label).filter((label): label is string => typeof label === 'string' && label.length > 0))
  }

  listSessions(): string[] {
    return this.panes()
      .map((pane) => pane.label)
      .filter((label): label is string => typeof label === 'string' && label.length > 0)
  }

  /** Sessions whose pane a herdr client has focused — someone is at it. */
  focusedSessions(): string[] {
    return this.panes()
      .filter((pane) => pane.focused === true)
      .map((pane) => pane.label)
      .filter((label): label is string => typeof label === 'string' && label.length > 0)
  }

  killSession(name: string): void {
    this.stopAttach(name)
    const pane = this.paneFor(name)
    if (!pane) return
    this.quiet(['pane', 'close', pane.pane_id])
  }

  /**
   * killSession for a caller that does not wait for the end: herdr answers a
   * close only once the pane's processes have gone, 235-410 ms for a Claude,
   * and killSession holds the main thread for all of it. The pane is found
   * first, from a fresh listing, and is out of every listing here from this
   * call on (closingPanes).
   */
  closeSessionSoon(name: string): void {
    this.stopAttach(name)
    const pane = this.paneFor(name)
    if (!pane) return
    const id = pane.pane_id
    this.closingPanes.add(id)
    const close = (): Promise<string> => this.runAsync(['pane', 'close', id], 5000)
    void close()
      .catch(close)
      .catch((error) => console.error(`herdr could not close the pane of '${name}':`, error))
      .finally(() => this.forgetClosed(id))
  }

  /**
   * The same listing on the async runner — the board probe's tick read
   * (perf/tempo, 2026-09-06). listSessions() above forks `pane list` inline,
   * which on a 3 s timer was the one periodic synchronous child left on
   * Electron main. An attach burst's snapshot answers first, as everywhere
   * else. A well-formed listing is ALSO published as the admission inventory
   * (the same strict rule refreshAdmissionCacheSoon applies), so the
   * captureAsync that follows resolves its pane from this read rather than
   * missing on a cold cache — through publishInventory, so a listing that
   * finishes after a newer one cannot roll the cache back. Failure or
   * malformed output REJECTS — distinguishable from an empty fleet — and
   * leaves the cache AND the admission backoff alone: the probe's failures
   * are its own.
   */
  async listSessionsAsync(): Promise<string[]> {
    return labelsOf(await this.panesAsync())
  }

  /** listSessions and focusedSessions from ONE listing, off the main thread: the idle sweep's question. */
  async sessionsInViewAsync(): Promise<{ sessions: string[]; focused: string[] }> {
    const panes = await this.panesAsync()
    return { sessions: labelsOf(panes), focused: labelsOf(panes.filter((pane) => pane.focused === true)) }
  }

  private async panesAsync(): Promise<HerdrPane[]> {
    if (this.attachSnapshot) return this.open(this.attachSnapshot)
    const startedAt = Date.now()
    let panes: HerdrPane[] | null
    try {
      panes = parsePaneListStrict(await this.runAsync(['pane', 'list'], 3000))
    } catch {
      panes = null
    }
    // A failure here is the probe's alone: its caller is single-flight and
    // interval-paced, so one bounded child per tick is the whole cost, and
    // it must NOT touch the admission backoff — a flaky herdr retried every
    // 3 s would otherwise keep dispatch admission backed off for good. It
    // THROWS rather than answering []: an empty fleet and a failed listing
    // are different facts, and the probe must not blank its map on the
    // second one.
    if (panes === null) throw new Error('herdr pane list failed or malformed')
    this.publishInventory(startedAt, panes)
    return this.open(panes)
  }

  /**
   * Create the pane and start the agent — unless the pane already exists AND
   * is genuinely running one, in which case do NOTHING and let the attach
   * reattach the live agent. That early return is the persistence guarantee.
   *
   * "A pane with this label exists" is NOT that condition, though it was the
   * original check. herdr persists pane LAYOUT, not processes: when the herdr
   * server dies (reboot, crash, `herdr update`), every agent dies with it, and
   * the next server restores the pane as a fresh shell wearing the old label —
   * a HUSK. Early-returning on a husk reattached Cookrew to an empty prompt
   * while reporting the agent recovered. Under tmux the two conditions were
   * the same condition, which is exactly why the port got it wrong.
   */
  private *ensureSessionSteps(spec: AttachSpec, on: BootWatch = {}): Steps<void> {
    if (!this.available()) return
    // One boot at a time from here until its pane wears its label: two looking side
    // by side would both take the idle starter pane, or both start a server.
    yield* enter()
    if (!(yield* this.ensureServerSteps())) throw new Error('herdr server did not come up on Cookrew\'s socket')

    const existing = yield* this.paneForSteps(spec.sessionName)
    on.found?.(existing !== null)
    if (existing) yield* leave()
    if (existing && !(yield* this.isHuskSteps(existing, spec))) {
      // The pane is healthy — but attachability is NOT durable, and that is a
      // separate failure from the husk.
      //
      // herdr restores panes from disk across a server restart WITHOUT their
      // agent registration, while the agent process keeps running. `agent
      // attach` resolves its target through that registry, so such a pane is
      // permanently unattachable: agent_not_found, terminal never opens,
      // transcript never renders. Measured on a live session — 5 of 17 panes
      // had a running agent and no registration.
      //
      // Re-reporting is idempotent and costs one call, so it happens on every
      // attach rather than only when the pane is created. The card binding is
      // looked at on every attach for the same reason (herdr persists pane
      // LAYOUT, not the metadata a source reported) and told again only when
      // the listing does not show it (wearsCard).
      yield* this.reportAgentSteps(existing, spec)
      const worn = on.card?.() ?? spec.card
      if (worn) yield* this.reportPaneCardToSteps(existing, worn)
      return
    }

    // The launch check passes a husk (a pane is there): it is here that a boot
    // would start. A `cd` would fail it, but only after a dozen seconds of verify.
    if (existing && this.folderGone(spec.cwd)) throw new Error(`the folder ${spec.cwd} is gone, so '${spec.sessionName}' was not booted`)
    const found = existing ? { pane: existing, origin: 'existing' as const } : yield* this.adoptOrCreateSteps(spec)
    const pane = found?.pane ?? null
    if (!pane?.pane_id) throw new Error(`herdr could not create a pane for '${spec.sessionName}'`)
    on.took?.(pane.pane_id, found?.origin ?? 'created')

    // Label FIRST: if the boot command fails, the pane is still findable and
    // killable by name rather than leaking as an unlabelled orphan.
    yield* quiet(['pane', 'rename', pane.pane_id, spec.sessionName])
    const namedPane = { ...pane, label: spec.sessionName }
    this.rememberPane(namedPane)
    yield* leave()

    // Boot from a FILE, not by typing the script.
    //
    // herdr has no "run this argv in a new pane" — a pane always starts a
    // shell — so the boot has to arrive as keystrokes. Typing the script
    // itself put ~2KB of exports on screen: at 100 columns that wraps to about
    // 24 rows, twice (the shell echoes it), which pushed the agent's own first
    // output off a 30-row pane entirely. tmux never shows this because it
    // passes the script as argv.
    //
    // Sourcing a file keeps the typed line to one short command, and sidesteps
    // shell-quoting hazards in the agent command as a side benefit.
    yield* this.bootIntoPaneSteps(pane.pane_id, spec, found?.origin ?? 'created')
    this.bootTimes.set(spec.sessionName, Date.now())

    // REQUIRED, not decorative: `agent attach` resolves its target through the
    // agent registry and fails with agent_not_found on a pane that merely runs
    // an agent. Reporting is what makes the pane attachable at all.
    //
    // It is also the orchestration seam. herdr runs its own detector on top of
    // this and will correct the state (observed: a reported state overridden
    // ~100ms later by herdr's own reading of a live claude TUI), which is the
    // signal Cookrew currently infers by scraping.
    yield* this.reportAgentSteps(namedPane, spec)

    // The card binding lands once the pane is labelled and booted: herdr's
    // chrome then shows Cookrew's card name and role instead of a raw shell.
    const card = on.card?.() ?? spec.card
    if (card) {
      yield* this.reportPaneCardToSteps(namedPane, card)
      // Named once herdr has detected the agent it just booted — async, so
      // the attach pays no fork for it.
      setTimeout(() => void this.reconcileAgentNames(), 8_000).unref?.()
    }
  }

  ensureSession(spec: AttachSpec): void {
    this.blocking(this.ensureSessionSteps(spec))
  }

  /**
   * When ensureSession last booted this session's agent: a husk recovered or a
   * pane made, null when it only ever re-attached a running agent. A husk is
   * still a pane to the inventory, so a waker that saw it alive learns here
   * that its agent is only now starting (agent-wake.ts). Cookrew's herdr config
   * turns herdr's own resume off (herdr-conf.ts), which makes the husk what
   * every restored pane is until something reaches its card.
   */
  lastBootAt(name: string): number | null {
    return this.bootTimes.get(name) ?? null
  }

  /**
   * The Cookrew card behind this pane, in herdr's own chrome: the pane
   * title is the card's name, the display-agent the card's name too (herdr's panel shows it), and
   * the workspace/cwd ride as metadata tokens. Display-only — Cookrew's
   * control flow never reads any of it back. A pane that wears the card already
   * (by the listing it was just found in) costs no child.
   */
  reportPaneCard(name: string, card: PaneCardInfo): void {
    const pane = this.paneFor(name)
    if (!pane) return
    this.reportPaneCardTo(pane, card)
  }

  /**
   * reportPaneCard with the pane already resolved (ensureSession's path). A pane whose listing
   * shows the card on it is told nothing (wearsCard): the child a report costs is kept for the
   * panes that need one. What was told is kept in a sweep's shared listing, so a second card
   * for the same pane in that sweep is compared with it and not with what the listing first said.
   */
  private *reportPaneCardToSteps(pane: HerdrPane, card: PaneCardInfo): Steps<void> {
    if (wearsCard(pane, card)) return
    yield* quiet([
      'pane', 'report-metadata', pane.pane_id, '--source', 'cookrew',
      ...(card.title.length > 0 ? ['--title', card.title] : []),
      '--display-agent', card.agent,
      '--token', `cookrew_terminal=${card.terminalId}`,
      '--token', `cookrew_workspace=${card.workspace}`,
      '--token', `cookrew_cwd=${card.cwd}`
    ])
    this.rememberTold(wearing(pane, card))
  }

  private reportPaneCardTo(pane: HerdrPane, card: PaneCardInfo): void {
    this.blocking(this.reportPaneCardToSteps(pane, card))
  }

  /**
   * The pane's TAB wears the card's name too, when the pane has it to itself.
   *
   * The pane title follows a rename (reportPaneCard), but a tab is labelled
   * once, when it is made — createInOwnTab names it after the card at that
   * moment — and kept that label through every rename after (measured: a card
   * renamed from a Chinese prompt still sat in a tab labelled "Finch"). A tab
   * holding several panes is shared, and names none of them. Labels that
   * drift without a rename are put back by reconcileTabLabels. Display-only,
   * best effort.
   */
  renameTab(name: string, label: string): void {
    this.renameTabOf(this.paneFor(name), label)
  }

  /**
   * A rename's whole herdr half — the tab and herdr's agent name — off ONE
   * pane listing: every herdr call is a synchronous fork on the main thread.
   */
  followRename(name: string, label: string, cardId?: string): void {
    const pane = this.paneFor(name)
    if (!pane) return
    this.renameTabOf(pane, label)
    this.nameAgentOn(pane.pane_id, label, cardId)
  }

  private renameTabOf(pane: HerdrPane | null, label: string): void {
    const tabId = pane?.tab_id
    if (!tabId || label.length === 0) return
    try {
      const tab = parseEnvelope(this.herdr(['tab', 'get', tabId]))?.tab as
        | { pane_count?: number; label?: string }
        | undefined
      if (tab?.pane_count !== 1 || tab.label === label) return
      this.quiet(['tab', 'rename', tabId, label])
    } catch {
      // Best effort by contract — the label is chrome, never control flow.
    }
  }

  /**
   * herdr's own name for the agent follows the card's (herdr-agent-name.ts):
   * `herdr agent get|prompt|wait <name>` then reach the card by the name it
   * wears. A card name herdr cannot hold clears herdr's, so it never keeps a
   * name the card gave up. Display-only, best effort, like the pane title.
   *
   * A rename lands here at once. Attaching names nothing: the panes'
   * names are kept by reconcileAgentNames, off the main thread.
   */
  nameAgent(name: string, cardName: string, cardId?: string): void {
    const pane = this.paneFor(name)
    if (pane) this.nameAgentOn(pane.pane_id, cardName, cardId)
  }

  private reconciling = false

  /**
   * herdr's agent names, put back where they dropped (owner, 2026-11-03).
   * herdr clears a name when the agent in its pane exits or is replaced — a
   * claude restarted in its pane, a codex relaunched — and nothing tells
   * Cookrew. One async `agent list` per tick reads every Cookrew pane's name
   * against its card's (the title Cookrew reported), and only the panes that
   * drifted are renamed, async too. It is also what names the panes of
   * workspaces nobody has opened since boot, and it puts drifted tab labels
   * back (reconcileTabLabels). Returns how many agents were renamed.
   */
  async reconcileAgentNames(): Promise<number> {
    if (this.reconciling || !this.available()) return 0
    this.reconciling = true
    try {
      const listed = parseEnvelope(await this.runAsync(['agent', 'list'], 3000))?.agents
      if (!Array.isArray(listed)) return 0
      const plan = planAgentNames(listed as ListedAgent[], this.agentNames)
      for (const kept of plan.keep) {
        if ((this.agentNames.get(kept.paneId)?.card ?? kept.card) === kept.card) {
          this.agentNames.set(kept.paneId, { card: kept.card, name: kept.name as string })
        }
      }
      let renamed = 0
      for (const change of plan.rename) {
        // A rename that landed while this tick read the list outranks it.
        const now = this.agentNames.get(change.paneId)
        if (now && now.card !== change.card) continue
        try {
          await this.runAsync(['agent', 'rename', change.paneId, change.name ?? '--clear'], 3000)
          // A direct rename that landed during the await wrote the newer
          // card; this tick's answer is stale, and the next one repairs herdr.
          const after = this.agentNames.get(change.paneId)
          if (after && after.card !== change.card) continue
          if (change.name === null) this.agentNames.delete(change.paneId)
          else this.agentNames.set(change.paneId, { card: change.card, name: change.name })
          renamed += 1
        } catch {
          // Taken meanwhile, or the agent left: the next tick reads again.
        }
      }
      await this.reconcileTabLabels(listed as ListedAgent[])
      return renamed
    } catch {
      return 0
    } finally {
      this.reconciling = false
    }
  }

  /**
   * The tab half of the same tick: a tab a card has to itself wears the
   * card's name again (herdr-tab-label.ts). Labels drift without a rename:
   * a pane moved out of a shared tab leaves its label on the pane that stays.
   * Display-only, so a broken listing just waits for the next tick.
   */
  private async reconcileTabLabels(agents: readonly ListedAgent[]): Promise<void> {
    try {
      const tabs = parseEnvelope(await this.runAsync(['tab', 'list'], 3000))?.tabs
      if (!Array.isArray(tabs)) return
      for (const change of planTabLabels(agents, tabs as ListedTab[])) {
        try {
          await this.runAsync(['tab', 'rename', change.tabId, change.label], 3000)
        } catch {
          // The tab closed meanwhile: nothing to name.
        }
      }
    } catch {
      // herdr unreachable: the next tick reads again.
    }
  }

  /** The name each pane's agent was last given, by the card name it came from. */
  private readonly agentNames = new Map<string, { card: string; name: string }>()

  /**
   * One fork in the usual case. herdr refuses a name another live agent
   * wears, and only then are the live names read for a free suffix. The name
   * a pane was given last is tried first, so a card that lost a clash once
   * keeps its suffix on every later rename instead of losing it again.
   */
  private nameAgentOn(paneId: string, cardName: string, cardId?: string): void {
    const base = herdrAgentName(cardName, cardId)
    if (base === null) {
      this.agentNames.delete(paneId)
      this.quiet(['agent', 'rename', paneId, '--clear'])
      return
    }
    const last = this.agentNames.get(paneId)
    const first = last?.card === cardName ? last.name : base
    if (this.tryAgentName(paneId, first)) {
      this.agentNames.set(paneId, { card: cardName, name: first })
      return
    }
    try {
      const agents = (parseEnvelope(this.herdr(['agent', 'list']))?.agents ?? []) as {
        pane_id?: string
        name?: string | null
      }[]
      const taken = new Set(
        agents.filter((a) => a.pane_id !== paneId && typeof a.name === 'string').map((a) => a.name as string)
      )
      const free = uniqueHerdrAgentName(base, taken)
      if (free !== first && this.tryAgentName(paneId, free)) {
        this.agentNames.set(paneId, { card: cardName, name: free })
        return
      }
    } catch {
      // Fall through: the name could not be given.
    }
    // Whatever refused it, the pane must not keep a name the card gave up.
    // The card is still remembered (name: base), so a reconcile tick read
    // before this rename cannot put the old card's name back.
    this.agentNames.set(paneId, { card: cardName, name: base })
    this.quiet(['agent', 'rename', paneId, '--clear'])
  }

  private tryAgentName(paneId: string, name: string): boolean {
    try {
      this.herdr(['agent', 'rename', paneId, name])
      return true
    } catch {
      return false
    }
  }

  /**
   * The workspace half of the binding: Cookrew's one herdr workspace wears
   * the ACTIVE Cookrew workspace's name, with tokens carrying its identity.
   * Panes from every Cookrew workspace share the one herdr workspace, so
   * the label tracks which one is live — each pane keeps its OWN workspace
   * as a token (see reportPaneCard), which is where the precise binding
   * lives.
   *
   * Told beside the main thread, one telling at a time, the newest words last
   * (newest-told.ts): what asks for it (the daemon's start, a rename, a switch
   * of workspace) does not wait, and hears of no failure. Waited for, it was
   * four herdr processes one after another in the daemon's start, and the
   * last of them (`workspace report-metadata`) took 113 ms in two starts of
   * three, 6 ms in the third (/api/health, 2026-12-26).
   */
  reportWorkspace(info: WorkspaceBinding): Promise<void> {
    return this.tellWorkspace(info)
  }

  private async tellWorkspaceOnce(info: WorkspaceBinding): Promise<void> {
    if (!this.available()) return
    // The workspace id comes off any pane: Cookrew's panes all live in the
    // one workspace adoptOrCreate made, and herdr reports it on each. A herdr
    // that is not running fails the listing, and nothing is told.
    const wsId = (await this.panesAsync()).find((pane) => pane.workspace_id)?.workspace_id
    if (!wsId) return
    const list = parseEnvelope(await this.runAsync(['workspace', 'list'], WORKSPACE_TELL_MS))
    const workspaces = (list?.workspaces ?? []) as { workspace_id?: string; label?: string }[]
    const current = workspaces.find((w) => w.workspace_id === wsId)
    if (current && current.label !== info.label && info.label.length > 0) {
      await this.quietAsync(['workspace', 'rename', wsId, info.label])
    }
    const tokens = Object.entries(info.tokens).flatMap(([key, value]) => [
      '--token',
      `${key}=${value}`
    ])
    if (tokens.length > 0) {
      await this.quietAsync(['workspace', 'report-metadata', wsId, '--source', 'cookrew', ...tokens])
    }
  }

  /** herdr beside the main thread, best effort: a failure is not an error. */
  private async quietAsync(args: string[]): Promise<void> {
    try {
      await this.runAsync(args, WORKSPACE_TELL_MS)
    } catch {
      // Best effort by contract — the binding is chrome, never control flow.
    }
  }

  /**
   * Register the agent so `agent attach` can resolve this pane.
   *
   * The state reported is the one herdr ALREADY holds, not a fixed 'idle'.
   * Asserting idle over a working agent would be a lie for as long as it takes
   * herdr's own detector to correct it — and Cookrew now feeds that state
   * straight into turn-tracker, where a spurious idle ends the turn early and
   * mints a checkpoint from a half-written reply. `unknown` is the honest
   * fallback: the status feed maps it to "no signal" and keeps inferring.
   */
  private *reportAgentSteps(pane: HerdrPane, spec: AttachSpec): Steps<void> {
    const known = pane.agent_status
    const state =
      known === 'idle' || known === 'working' || known === 'blocked' ? known : 'unknown'
    const kind = pane.agent && pane.agent.length > 0 ? pane.agent : herdrAgentKind(spec.command)
    yield* quiet([
      'pane', 'report-agent', pane.pane_id,
      '--source', 'cookrew',
      // Prefer what herdr already recorded: a pane whose registration is being
      // restored keeps the agent it actually runs, even if the node's command
      // has since been edited.
      '--agent', kind,
      '--state', state
    ])
    // Release lifecycle authority IMMEDIATELY. Reporting with a source CLAIMS
    // it, and herdr's detector then stands down waiting for updates this
    // source will never send — measured: every pane stuck at 'unknown' seq 0,
    // `agent prompt --wait` stalling by definition, and one release-agent
    // flipping the pane to detector-tracked 'idle' seq 1.
    yield* this.releaseKeepingRegistrationSteps(pane.pane_id, kind, state)
  }

  /**
   * Release authority WITHOUT losing the registration.
   *
   * "The registry entry survives the release" turned out to be true only for
   * kinds herdr's detector recognizes (claude, codex, pi, ...) — the detector
   * re-registers them the moment authority is free. A kind with NO detector
   * ('shell', any unrecognized binary) has nobody to re-register it, so the
   * release ERASES it: `agent attach` resolves nothing, the attach client
   * exits instantly, and the card renders blank — measured on every shell
   * terminal after a server restart.
   *
   * The rule is empirical rather than a hardcoded kind list: release, look,
   * and if the registration vanished, re-report and KEEP authority. For a
   * detectorless kind an un-released source costs nothing — there is no
   * detector being muzzled, and the reported state is as true as any.
   */
  private *releaseKeepingRegistrationSteps(paneId: string, kind: string, state: string): Steps<void> {
    yield* quiet(['pane', 'release-agent', paneId, '--source', 'cookrew', '--agent', kind])
    if (yield* this.agentResolvableSteps(paneId)) return
    yield* quiet([
      'pane', 'report-agent', paneId,
      '--source', 'cookrew',
      '--agent', kind,
      '--state', state
    ])
  }

  /**
   * A HUSK: the pane's label survived the herdr server dying, its agent did
   * not. herdr restores the pane from disk as a fresh shell — measured:
   *
   *   before server restart   label=cookrew_x  agent process pid ALIVE
   *   after  server restart   label=cookrew_x  same label, bare zsh prompt
   *
   * The verdict deliberately IGNORES `agent_status`. A restored pane initially
   * carries its PERSISTED status (e.g. 'idle') and only decays to 'unknown'
   * once herdr's detector finds nothing — so at the moment Cookrew checks, a
   * husk still claims to be a live agent. That field lying at exactly the
   * wrong instant is what sank the first attempt at this fix.
   *
   * What cannot lie is the pane's FOREGROUND PROCESS. The boot script `exec`s
   * the agent, so a live agent pane's foreground is the agent binary; when
   * that process dies with the server, the restored pane's foreground is a
   * bare login shell. Three verdicts, ordered by what they risk:
   *
   *   - process-info unanswerable  -> NOT a husk. Booting is TYPED into the
   *     pane, so misreading a live agent would paste a shell command into its
   *     prompt — worse than failing to recover. No answer, no action.
   *   - root AND foreground are the bare shell alone, but an AGENT was
   *     expected -> husk.
   *   - foreground absent (shell still spawning after restore) -> not yet;
   *     the poll waits for it to show the shell, and a window that expires
   *     first refuses to act.
   *
   * herdr's own resume shares this pane: it restarts the agent it recorded
   * as a child of the restored shell. That pane is LIVE, not a husk, and the
   * foreground is what says so (see paneRuns). Cookrew's config turns that
   * resume off (herdr-conf.ts: its agent lacks Cookrew's env), so this reading
   * is for a server that did not start on that config, or a herdr too old to
   * know the key, and such an agent is left running rather than replaced.
   *
   * A terminal whose command IS a shell can't be told apart from its husk —
   * both show a shell — so it is never rebooted. It loses only env vars on
   * server death, not an agent, and wiping a live shell to fix that is the
   * wrong trade.
   */
  private *isHuskSteps(pane: HerdrPane, spec: AttachSpec): Steps<boolean> {
    const expected = agentKind(spec.command)
    if (SHELL_NAMES.test(expected) || expected === 'shell') return false

    // Poll rather than peek: immediately after a server restart, process-info
    // ERRORS transiently, then reports the restored shell's RC INIT — child
    // processes like `git` from a prompt framework. A peek that treated
    // "not a shell" as "must be the agent" mistook that `git` for a live
    // agent and silently skipped recovery (measured; it flipped run to run
    // with rc timing). Only three readings end the poll, and two of them are
    // POSITIVE identifications rather than absences:
    //
    //   agent visible  -> live, leave it alone
    //   bare shell     -> husk. On an agent pane, a shell in the foreground
    //                     means the agent is not there — an rc-init flicker
    //                     only ever happens on a freshly restored shell,
    //                     which is a husk by definition
    //   window expires -> refuse to act; booting types into the pane, and
    //                     "I could not tell" is not a license to type
    const deadline = Date.now() + this.settleMs
    const gap = pollGaps(POLL_MIN_MS, POLL_MAX_MS)
    for (;;) {
      const seen = yield* this.paneRunsSteps(pane.pane_id, expected, spec.sessionName)
      if (seen === 'agent') return false
      if (seen === 'shell') return true
      // A registered DIFFERENT agent plus a non-shell root is the durable
      // command-edit/migration shape: exact reattach means preserving that live
      // process, never waiting for it to turn into the node's newer command.
      // The old per-pane settle loop compounded this known mismatch to 16.4s
      // for eight terminals. Keep polling an unregistered `other`, though: a
      // restored shell can be doing transient rc work and may still settle into
      // the positive bare-shell verdict that licenses recovery.
      if (seen === 'other' && pane.agent && pane.agent !== expected) return false
      if (Date.now() >= deadline) return false
      yield* sleep(gap())
    }
  }

  /**
   * What the pane is running, judged by its ROOT process — never by the
   * foreground group.
   *
   * The foreground group was the first design and it typed a boot command
   * into a LIVE claude (2026-08-09, twice): job control moves the foreground
   * to whatever a TUI agent's current tool is running, so a claude mid
   * Bash-tool presents a bare `sh` with no claude in the group at all —
   * indistinguishable from a husk by that witness.
   *
   * The root cannot be fooled that way. The boot script `exec`s the agent, so
   * a live pane's root IS the agent process for the pane's whole life,
   * whatever its tools are doing. Verified live: the pane whose foreground
   * read as `sh` had root argv `claude --permission-mode ... --resume ...`.
   *
   * But a bare-shell ROOT is not a bare shell. herdr itself resumes the agent
   * it recorded for a restored pane, by running it as a CHILD of the restored
   * login shell (2026-11-09, card Roaster: root `-zsh`, foreground claude.exe,
   * started a second after the restore). The root then reads `-zsh` for that
   * agent's whole life, and judging by it alone typed the boot line into the
   * live claude, then retyped it every beat. So a bare root licenses typing
   * only with the FOREGROUND agreeing: the shell itself in front, and nothing
   * else. Neither witness can be fooled alone in the way that matters — an
   * agent under the shell is in the foreground group, and a tool under an
   * exec'd agent is under an agent root.
   *
   * herdr reports the root pid (`shell_pid`) and the foreground; the root's
   * argv comes from ps. The classifications, and what each licenses:
   *
   *   'agent'   — expected token in the root argv, or an agent of the
   *               expected kind in the foreground (claude, claude.exe, node
   *               running claude's script). Live; never touch.
   *   'booting' — the root or foreground is running this session's boot
   *               script. In flight; wait, never type.
   *   'shell'   — the root is a bare shell AND the foreground is that shell
   *               alone, where an agent was expected: a husk, or typed keys
   *               that were dropped. The only state that licenses typing.
   *   'other'   — anything else, including an unreadable foreground; wait.
   */
  private *paneRunsSteps(paneId: string, expected: string, sessionName: string): Steps<PaneRun> {
    try {
      const result = parseEnvelope(yield* herdr(['pane', 'process-info', '--pane', paneId]))
      if (!result) return 'unanswerable'
      const info = result.process_info as
        | { shell_pid?: unknown; foreground_process_group_id?: unknown; foreground_processes?: unknown }
        | undefined
      const pid = info?.shell_pid
      if (typeof pid !== 'number') return 'unanswerable'
      const argv = (yield* run('ps', ['-o', 'args=', '-p', String(pid)])).trim()
      if (argv.length === 0) return 'unanswerable'
      const group = info?.foreground_process_group_id
      return classifyPaneRun(
        {
          rootPid: pid,
          rootArgv: argv,
          foreground: Array.isArray(info?.foreground_processes) ? info.foreground_processes : [],
          foregroundGroup: typeof group === 'number' ? group : null
        },
        expected,
        sessionName
      )
    } catch {
      return 'unanswerable'
    }
  }

  /**
   * The pane's foreground process name; `ok: false` when herdr could not
   * answer, `name: null` when it answered "nothing yet". Callers act on the
   * difference — see isHusk.
   */
  private *foregroundSteps(paneId: string): Steps<{ ok: boolean; name: string | null }> {
    try {
      const result = parseEnvelope(yield* herdr(['pane', 'process-info', '--pane', paneId]))
      if (!result) return { ok: false, name: null }
      const info = result.process_info as
        | { foreground_processes?: { name?: unknown; argv0?: unknown }[] }
        | undefined
      const front = info?.foreground_processes?.[0]
      if (!front) return { ok: true, name: null }
      // argv0 over name: login shells report argv0 '-zsh' but name may be the
      // underlying binary ('bash' on macOS zsh panes, observed live).
      const raw = String(front.argv0 ?? front.name ?? '').replace(/^-/, '')
      return { ok: true, name: raw.length > 0 ? raw : null }
    } catch {
      return { ok: false, name: null }
    }
  }

  /**
   * Block until the pane can receive keystrokes (its shell exists). Bounded:
   * a pane that never reports a foreground process gets typed at anyway after
   * the grace, which at worst repeats the original symptom instead of adding
   * a new failure mode.
   */
  private *waitForShellSteps(paneId: string): Steps<void> {
    const deadline = Date.now() + this.settleMs
    const gap = pollGaps(POLL_MIN_MS, POLL_MAX_MS)
    while (Date.now() < deadline) {
      const front = yield* this.foregroundSteps(paneId)
      if (front.ok && front.name !== null) return
      yield* sleep(gap())
    }
  }

  /**
   * Type the boot command and VERIFY it took — retyping until it does.
   *
   * herdr has no "run this argv in a pane": booting arrives as keystrokes, and
   * keystrokes into a freshly created or freshly restored pane are sometimes
   * dropped even after a foreground process is visible (measured: identical
   * runs flip between booted and a bare prompt). One-shot typing therefore
   * cannot be trusted; nothing about it reports failure.
   *
   * The boot `exec`s the agent, which IS the verification signal: success
   * means the pane's foreground stops being a shell. Verified boots make both
   * first creation and husk recovery deterministic instead of timing-lucky.
   *
   * A terminal whose command is itself a shell has no such signal — its
   * foreground is a shell before and after — so it is typed once, unverified,
   * exactly as before. Retyping into it could stack boot commands in the NEW
   * shell, which is worse than the flake being guarded against.
   */
  private *bootIntoPaneSteps(paneId: string, spec: AttachSpec, origin: PaneOrigin): Steps<void> {
    const bootPath = path.join(spec.cliDir, `boot-${spec.sessionName}.sh`)
    // PtyManager creates the runtime dir, but this backend must not depend on
    // the caller having done so — a missing dir would throw here and take the
    // whole terminal down.
    mkdirSync(spec.cliDir, { recursive: true })
    writeFileSync(bootPath, `${bootCommand(spec)}\n`, { mode: 0o700 })

    // ctrl+u FIRST, every time. rc-init keystrokes are not reliably dropped —
    // they can be BUFFERED and flush after init (measured 2026-08-09: a retype
    // stacked a second boot line into the input of the claude the FIRST line
    // had just booted). The kill-line clears whatever is pending, in order,
    // before this line arrives — so a retype can never stack, whichever of
    // buffered or dropped the previous attempt turned out to be.
    const type = function* (this: HerdrHostMultiplexer): Steps<void> {
      yield* this.waitForShellSteps(paneId)
      yield* quiet(['pane', 'send-keys', paneId, 'ctrl+u'])
      yield* quiet(['pane', 'send-text', paneId, `clear; exec sh ${bootPath}`])
      yield* quiet(['pane', 'send-keys', paneId, 'enter'])
    }.bind(this)

    const expected = agentKind(spec.command)
    if (SHELL_NAMES.test(expected) || expected === 'shell') {
      yield* type()
      return
    }

    // Retype discipline, shaped by two live failures pulling opposite ways:
    // a single type is not trusted (rc init can eat it), but retyping typed
    // junk into a live agent TWICE — once because the verifier watched the
    // foreground group, once because "dropped" keys were actually buffered.
    // So: retype ONLY while the ROOT process is still a bare shell (positive
    // evidence the boot has not begun), a full beat apart, with ctrl+u making
    // each attempt self-cleaning.
    //
    // A bare root is ALSO what a shell still in its rc init looks like (11-01:
    // an oh-my-zsh compinit held a fresh pane for 10-30 s). Its keys were not
    // dropped, they are queued, and the terminal echoes them — so a boot line
    // still standing last on the screen is waiting its turn, and is not retyped.
    //
    // Every line waits for a 'shell' reading, except the first into a pane
    // this call CREATED: nothing can run in it yet but its rc init, whose keys
    // queue. A pane that cannot be read at all (no ps) types blind only when
    // nothing could be running in it, created or adopted, as it always did.
    //
    // An EXISTING (or adopted) pane's first line needs the bare shell to HOLD
    // for a settle window, not one reading. herdr starts the agent it recorded
    // about a second after it restores the shell (11-09: shell 11:19:57, claude
    // 11:19:58), so a reading taken in that second is a true bare prompt that
    // is about to stop being one. Any other reading restarts the window.
    //
    // 'agent' and 'booting' END the wake: the line was taken, or something else
    // started the agent. Nothing after that is evidence of a drop, so nothing
    // after that is typed. A small gap stays between the last reading and the
    // keys themselves; closing it needs a "send only if the foreground is X"
    // that herdr does not have.
    const gap = pollGaps(POLL_MIN_MS, POLL_MAX_MS)
    let deadline = Date.now() + this.settleMs * 6
    let lastTypedAt: number | null = null
    let shellSince: number | null = null
    let looked = false
    const typeNow = function* (this: HerdrHostMultiplexer): Steps<void> {
      yield* type()
      lastTypedAt = Date.now()
      // The retype window runs from the first line, however long it took.
      deadline = lastTypedAt + this.settleMs * 6
    }.bind(this)
    if (origin === 'created') yield* typeNow()
    for (;;) {
      const seen = yield* this.paneRunsSteps(paneId, expected, spec.sessionName)
      if (seen === 'agent' || seen === 'booting') return
      if (lastTypedAt === null) {
        const blind = !looked && seen === 'unanswerable' && origin === 'adopted'
        looked = true
        shellSince = seen === 'shell' ? (shellSince ?? Date.now()) : null
        if (blind || (shellSince !== null && Date.now() - shellSince >= this.settleMs)) yield* typeNow()
      } else if (seen === 'shell' && Date.now() - lastTypedAt >= this.settleMs) {
        if (!(yield* this.bootLineWaitingSteps(paneId, spec.sessionName))) yield* type()
        lastTypedAt = Date.now()
      }
      if (Date.now() >= deadline) return
      yield* sleep(gap())
    }
  }

  /**
   * Is this session's boot line the last thing the pane shows? Then the shell
   * has not read it yet: the terminal echoed it and nothing came after. A
   * prompt drawn under it means the shell is past its rc and the line is gone
   * (run, or flushed with the rest of the typeahead), and so does a dead
   * agent's line on a restored husk. Unknown counts as no, which retypes
   * exactly as before: the boot script's typeahead flush keeps a stacked line
   * out of the agent either way.
   */
  private *bootLineWaitingSteps(paneId: string, sessionName: string): Steps<boolean> {
    try {
      const screen = yield* herdr(['pane', 'read', paneId, '--source', 'recent-unwrapped'])
      const last = screen
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line.length > 0)
        .pop()
      return last?.includes(`boot-${sessionName}.sh`) ?? false
    } catch {
      return false
    }
  }

  /**
   * Take over the server's idle starter pane, or split a new one.
   *
   * A freshly started herdr server already has one unlabelled shell pane. If
   * Cookrew always split, that pane would sit in every workspace forever as a
   * stray shell that belongs to no terminal node — visible in herdr, owned by
   * nobody, and skipped by the reaper because it has no Cookrew label.
   *
   * Adoption is safe ONLY for a pane nothing runs in. The server is shared:
   * Alma opens its own agent chats here, unlabelled, and on 2026-12-21 two
   * recruits took over two of them (a working Claude and a finished one), so
   * each card wore another agent's pane and showed none of its history. A
   * pane herdr already knows an agent in is never adopted. Note the adopted
   * pane keeps the SERVER's env rather than this spec's, so the boot command
   * exports what the agent needs instead of relying on the split.
   */
  private *adoptOrCreateSteps(spec: AttachSpec): Steps<{ pane: HerdrPane | null; origin: PaneOrigin }> {
    const panes = yield* this.panesSteps()
    const idle = panes.find((pane) => !pane.label && !pane.agent)
    if (idle) return { pane: idle, origin: 'adopted' }

    // An isolated herdr session starts with NO panes at all, and `pane split`
    // fails with pane_not_found when there is nothing to split. The first
    // terminal therefore creates the workspace that every later pane splits
    // from — which is also the shape the product wants: one herdr workspace
    // holding one pane per Cookrew agent.
    if (panes.length === 0) {
      const created = parseEnvelope(yield* herdr(['workspace', 'create', '--cwd', spec.cwd]))
      return { pane: (created?.root_pane ?? null) as HerdrPane | null, origin: 'created' }
    }

    const tabbed = yield* this.createInOwnTabSteps(spec, panes)
    if (tabbed) return { pane: tabbed, origin: 'created' }

    const split = parseEnvelope(
      yield* herdr(['pane', 'split', '--direction', 'right', '--cwd', spec.cwd, ...envArgs(spec)])
    )
    return { pane: (split?.pane ?? null) as HerdrPane | null, origin: 'created' }
  }

  /**
   * A new pane in a tab of its own, labelled with the card's name and not
   * focused, or null so the caller splits as before.
   *
   * A split lands in the FOCUSED pane's tab. The Alma service
   * (~/.cookrew/alma-herdr/service.sh) then gives each crowded pane its own
   * tab, but it moves the FIRST one, which is the old focused pane, into a tab
   * named after that pane. The new card stayed behind in a tab wearing its
   * neighbour's name. Measured 2026-11-25: four tabs said "Cookrew_dev" and
   * three said "Relay", each holding a different card (herdr-tab-label.ts).
   */
  private *createInOwnTabSteps(spec: AttachSpec, panes: readonly HerdrPane[]): Steps<HerdrPane | null> {
    const workspace = panes.find((pane) => pane.label && pane.workspace_id)?.workspace_id
      ?? panes.find((pane) => pane.workspace_id)?.workspace_id
    const label = spec.card?.agent.trim() ?? ''
    try {
      const created = parseEnvelope(
        yield* herdr([
          'tab', 'create',
          ...(workspace ? ['--workspace', workspace] : []),
          ...(label.length > 0 ? ['--label', label] : []),
          '--cwd', spec.cwd,
          '--no-focus',
          ...envArgs(spec)
        ])
      )
      const pane = created?.root_pane as HerdrPane | undefined
      if (typeof pane?.pane_id === 'string' && pane.pane_id.length > 0) return pane
      // A tab with no pane we can use would sit there as a stray shell once
      // the caller splits instead.
      const tabId = (created?.tab as { tab_id?: unknown } | undefined)?.tab_id
      if (typeof tabId === 'string' && tabId.length > 0) yield* quiet(['tab', 'close', tabId])
      return null
    } catch {
      return null
    }
  }

  /**
   * `agent attach` and not `session attach`: attach is pane-scoped, so this
   * streams ONE pane with no chrome and no other pane's content.
   */
  private *attachSpawnSteps(spec: AttachSpec): Steps<AttachSpawn> {
    const pane = yield* this.paneForSteps(spec.sessionName)
    if (!pane) throw new Error(`no herdr pane labelled '${spec.sessionName}' — ensureSession first`)

    // The attach must not be able to exit INSTANTLY. `agent attach` resolves
    // its target through herdr's agent registry, and an unresolvable target
    // makes the client print agent_not_found and exit within milliseconds —
    // which is not merely a blank card: node-pty's exit callback has a known
    // native crash window for near-instant exits (Napi::Error in the
    // ThreadSafeFunction -> libc++ abort, the 2026-08-08 launch crash). The
    // registry entry is runtime state that outages can drop while the pane
    // lives on, so it is verified — and repaired — before argv is handed out.
    yield* this.ensureAgentResolvableSteps(pane.pane_id, spec)

    // --takeover is REQUIRED, not a convenience. Cookrew drops its client by
    // killing the PTY (workspace switch, app quit), which herdr sees as a
    // client that never detached; without takeover the next attach does not
    // get the pane and the terminal comes back blank. Cookrew is the only
    // client of its own herdr session, so there is nobody to steal from.
    return {
      file: 'herdr',
      args: ['agent', 'attach', pane.pane_id, '--takeover'],
      // Without this the attach resolves the DEFAULT socket and dies with
      // server_not_running while the pane sits healthy on Cookrew's server —
      // the e2e probe masked it by injecting the session env by hand, which
      // is why it only surfaced in the running app.
      env: { HERDR_SESSION: this.session, HERDR_CONFIG_PATH: this.configPath }
    }
  }

  attachSpawn(spec: AttachSpec): AttachSpawn {
    return this.blocking(this.attachSpawnSteps(spec))
  }

  /**
   * Make `agent attach <pane>` resolvable, re-reporting the agent when the
   * registry entry is missing. Idempotent and cheap when already resolvable
   * (one `agent get`). Best effort beyond that: if herdr still cannot resolve
   * after a repair, the attach will fail visibly — but that is the rare tail,
   * not the common case this closes.
   */
  private *ensureAgentResolvableSteps(paneId: string, spec: AttachSpec): Steps<void> {
    if (yield* this.agentResolvableSteps(paneId)) return
    yield* quiet([
      'pane', 'report-agent', paneId,
      '--source', 'cookrew',
      '--agent', herdrAgentKind(spec.command),
      '--state', 'idle'
    ])
    // Same discipline as reportAgent: un-muzzle the detector where one
    // exists, but never at the cost of the registration itself.
    yield* this.releaseKeepingRegistrationSteps(paneId, herdrAgentKind(spec.command), 'idle')
    // Registration propagates asynchronously; give it a bounded moment so the
    // attach spawned right after this does not race it.
    const deadline = Date.now() + Math.min(this.settleMs, 1000)
    const gap = pollGaps(POLL_MIN_MS, POLL_MAX_MS)
    while (Date.now() < deadline) {
      if (yield* this.agentResolvableSteps(paneId)) return
      yield* sleep(gap())
    }
  }

  /** Does herdr's agent registry resolve this pane right now? */
  private *agentResolvableSteps(paneId: string): Steps<boolean> {
    try {
      return parseEnvelope(yield* herdr(['agent', 'get', paneId])) !== null
    } catch {
      return false
    }
  }

  /**
   * The same registry question on the ASYNC runner (Sol r10 P1): the delivery
   * legs are already async, and the sync `agent get` was one more inline fork
   * on Electron main per submission. Bounded like the admission refresh; a
   * spawn/exit/timeout failure reads as unresolvable, which the caller maps
   * to the honest 'failed'. `signal` (Sol r11 P0-4): a cancellation during
   * THIS await is the resolution-gap window — the child dies now, the lookup
   * reads unresolvable, and the caller's own post-await revalidation refuses
   * the submission.
   */
  private async agentResolvableAsync(paneId: string, signal?: AbortSignal): Promise<boolean> {
    try {
      return parseEnvelope(await this.runAsync(['agent', 'get', paneId], 3000, signal)) !== null
    } catch {
      return false
    }
  }

  /**
   * Pane resolution rides the cached inventory (Sol r10 P1): a capture on a
   * cold cache answers null — "no view of the pane", which every caller
   * already tolerates — while the refresh runs, instead of forking readPanes
   * inline. The read itself remains one bounded synchronous CLI call for the
   * Multiplexer interface's synchronous callers (board pane snapshots); the
   * dispatch engine's delivery legs use captureAsync/captureDeepAsync below,
   * which fork nothing synchronously at all.
   */
  capture(name: string): string | null {
    const pane = this.paneFromInventory(name)
    if (!pane) return null
    try {
      // recent-unwrapped: scrollback with herdr's soft wrapping undone, which
      // is what a scraper wants and what `capture-pane -p` approximates.
      return this.herdr(['pane', 'read', pane.pane_id, '--source', 'recent-unwrapped'])
    } catch {
      return null
    }
  }

  /**
   * Rows as they stand on the pane, not unwrapped: `recent-unwrapped` joins a
   * row that fills the width to the next, and a menu's rows are read by column
   * (shared/wait-choice.ts). `lines` reaches further back than herdr's default.
   */
  async captureRowsAsync(name: string, lines?: number): Promise<string | null> {
    const pane = this.paneFromInventory(name)
    if (!pane) return null
    try {
      return await this.runAsync(['pane', 'read', pane.pane_id, '--source', 'recent', ...(lines ? ['--lines', String(lines)] : [])], 5000)
    } catch {
      return null
    }
  }

  /** The same read, reaching `lines` rows back instead of herdr's default. */
  captureDeep(name: string, lines: number): string | null {
    const pane = this.paneFromInventory(name)
    if (!pane) return null
    try {
      return this.herdr([
        'pane', 'read', pane.pane_id,
        '--source', 'recent-unwrapped',
        '--lines', String(Math.max(1, lines))
      ])
    } catch {
      return null
    }
  }

  /**
   * The DELIVERY-LEG capture (Sol r10 P1): pane resolved from the cached
   * inventory, the read itself on the async runner — zero synchronous runner
   * calls on Electron main, which is the structural gate dispatch enforces.
   * Null on a cold cache or a failed read; the engine classifies both as the
   * honest "no view of the pane" it already handles (F3: unconfirmed is not
   * undelivered). The conductor wires the dispatch deps' capture/captureDeep
   * here for herdr hosts.
   */
  async captureAsync(name: string): Promise<string | null> {
    const pane = this.paneFromInventory(name)
    if (!pane) return null
    try {
      return await this.runAsync(
        ['pane', 'read', pane.pane_id, '--source', 'recent-unwrapped'],
        5000
      )
    } catch {
      return null
    }
  }

  /**
   * The pane's recent history in colour, wrapped at its width (`recent`, not
   * `recent-unwrapped`: a viewer lays it out row for row). Measured on a
   * busy agent: 1000 lines are ~82 KB and ~0.5 s through the CLI — which is
   * why viewers fetch it ahead of a scroll, never during one.
   */
  async historyAnsiAsync(name: string, lines: number): Promise<string | null> {
    const pane = this.paneFromInventory(name)
    if (!pane) return null
    try {
      return await this.runAsync(
        ['pane', 'read', pane.pane_id, '--source', 'recent', '--ansi', '--lines', String(Math.max(1, Math.floor(lines)))],
        5000
      )
    } catch {
      return null
    }
  }

  /** captureAsync, reaching `lines` rows back — the landing-check depth. */
  async captureDeepAsync(name: string, lines: number): Promise<string | null> {
    const pane = this.paneFromInventory(name)
    if (!pane) return null
    try {
      return await this.runAsync(
        [
          'pane', 'read', pane.pane_id,
          '--source', 'recent-unwrapped',
          '--lines', String(Math.max(1, lines))
        ],
        5000
      )
    } catch {
      return null
    }
  }

  /**
   * EXACT scroll position — a live `herdr pane list` read (paneFor). This stays
   * synchronous ON PURPOSE: scrollAnchor() reads the same value and it becomes
   * TurnRecord.scrollLine, a persistent checkpoint anchor into the transcript.
   * A stale anchor is a mark that points at the wrong place — worse than a slow
   * one. The hot ACTIVITY path does NOT come through here; it uses the stale
   * inventory (scrollStateStale) via pty.ts's cached wrapper.
   */
  scrollState(name: string): ScrollState {
    return toScrollState(this.paneFor(name))
  }

  /**
   * The same exact reading, asked BESIDE the main thread: a fresh listing over
   * the async runner, never the bounded-stale inventory. What a turn's start
   * anchor reads (turn-tracker.ts), which is why it may not be stale; the
   * answer comes sooner than the waited-for child's did, and nothing waits
   * for it. Nulls when herdr gave no answer, as for a pane that is not there.
   */
  async scrollStateAsync(name: string): Promise<ScrollState> {
    try {
      return toScrollState((await this.panesAsync()).find((pane) => pane.label === name) ?? null)
    } catch {
      return { scrollRow: null, historySize: null }
    }
  }

  /**
   * Bounded-stale scroll position for the ACTIVITY/LOD readout — served from the
   * async inventory (paneFromInventory), never a synchronous fork. activityOf
   * runs per tracked terminal on every output change AND on every /api/state and
   * /api/activity poll; the exact path above forked `herdr pane list` once per
   * terminal per 500ms cache miss, measured at 94.5% of main-thread JS. A scroll
   * indicator tolerates bounded staleness, so the activity path reads this
   * instead: one async refresh per 500ms shared across ALL terminals, zero forks
   * on the read path. This must NEVER feed a checkpoint anchor — see scrollState.
   */
  scrollStateStale(name: string): ScrollState {
    return toScrollState(this.paneFromInventory(name))
  }

  /**
   * The pid of the process running INSIDE the pane.
   *
   * `--pane` is a FLAG here, not a positional argument — passing the id
   * positionally makes herdr answer "unknown option" and this returned null for
   * every pane, which would silently break codex rollout binding (it resolves
   * the agent by pane pid via lsof).
   *
   * `shell_pid` is the right field: the boot script `exec`s the agent, so the
   * pane's shell process IS the agent process.
   */
  panePid(name: string): number | null {
    const pane = this.paneFor(name)
    if (!pane) return null
    try {
      const result = parseEnvelope(this.herdr(['pane', 'process-info', '--pane', pane.pane_id]))
      const info = result?.process_info as
        | { shell_pid?: unknown; foreground_processes?: { pid?: unknown }[] }
        | undefined
      const pid = info?.shell_pid ?? info?.foreground_processes?.[0]?.pid
      return typeof pid === 'number' ? pid : null
    } catch {
      return null
    }
  }

  /**
   * The pid of the AGENT in the pane: the leader of the pane's foreground
   * process group. In a pane Cookrew booted that is the shell itself (the boot
   * script `exec`s the agent); in a pane whose shell STARTED the agent (an
   * Alma chat a card was put on) it is the agent, a child of the shell, which
   * the shell pid never names. Falls back to panePid.
   */
  paneAgentPid(name: string): number | null {
    const pane = this.paneFor(name)
    if (!pane) return null
    try {
      const result = parseEnvelope(this.herdr(['pane', 'process-info', '--pane', pane.pane_id]))
      return agentPidOf(result?.process_info)
    } catch {
      return null
    }
  }

  /** paneAgentPid beside the main thread: a fresh listing, then the pane's processes, both over the async runner. */
  async paneAgentPidAsync(name: string): Promise<number | null> {
    try {
      const pane = (await this.panesAsync()).find((candidate) => candidate.label === name)
      if (!pane) return null
      const result = parseEnvelope(await this.runAsync(['pane', 'process-info', '--pane', pane.pane_id], 3000))
      return agentPidOf(result?.process_info)
    } catch {
      return null
    }
  }

  /**
   * herdr does not report a pane's start command or start time, so this is
   * null rather than a guess. Callers use it to bind a pre-existing pane to a
   * session file; with herdr the binding is reported the other way round (via
   * `pane report-agent-session`), so the missing answer costs nothing.
   */
  paneLaunch(): PaneLaunch | null {
    return null
  }

  jumpToText(): void {
    // capabilities.copyModeSearch is false; callers check it.
  }

  exitCopyMode(): void {
    // No copy-mode to leave.
  }

  reloadConfig(): void {
    if (!this.available()) return
    this.quiet(['server', 'reload-config'])
  }

  /**
   * Ask herdr when the agent stopped working, instead of inferring it.
   *
   * Async, and deliberately NOT routed through this class's synchronous runner:
   * the wait lasts as long as the agent takes, and execFileSync would freeze
   * the main process for exactly that long.
   */
  /**
   * MONOTONIC binding revision per pane name (Sol r11 P1): every
   * reportAgentSession request mints the next number, and only the body
   * holding the LATEST revision may publish. Revisions survive entry
   * completion — they never reset while the process lives.
   */
  private readonly sessionReportRevs = new Map<string, number>()
  /**
   * The one in-flight transcript-binding report per pane name — its
   * revision, the path it will publish, and the controller a successor
   * fires to supersede it. The r10 shape keyed name+path, which prevented
   * duplicates but let an OLD-path and a rotated NEW-path report race as
   * independent children: when the newer command landed first and the older
   * completed last, herdr stayed rebound to the predecessor transcript
   * indefinitely (Sol r11 P1).
   */
  private readonly sessionReports = new Map<
    string,
    { rev: number; path: string; abort: AbortController }
  >()

  /**
   * Report the agent's transcript path to herdr.
   *
   * The `--agent` label is REQUIRED by the CLI, and it is read back off the
   * pane rather than threaded down from the caller: herdr already stores what
   * `report-agent` declared, so the value survives an app restart where the
   * pane exists but Cookrew never re-ran ensureSession for it.
   *
   * ASYNC-SAFE (Sol r10 P1): this sits on the dispatch accept path —
   * beginWork → watchSessionTurns calls it before the 202 — and the old
   * shape ran paneFor → readPanes plus the `quiet` report as TWO synchronous
   * forks there. The pane now resolves from the cached inventory and the
   * report rides the async runner, fire-and-forget. A cold cache SKIPS the
   * report and retries asynchronously once the kicked refresh publishes
   * (bounded attempts, unref'd waits) — dropping a beat is safe because the
   * binding is idempotent and re-reported on every attach and every watch
   * refresh anyway.
   *
   * SERIALIZED PER PANE with a monotonic revision (Sol r11 P1): a request
   * for the path already in flight is a duplicate and drops; a request for
   * a DIFFERENT path supersedes — the predecessor's child is aborted, its
   * body loses the revision race and may not publish, and only the latest
   * requested path ever reaches herdr. A rotation therefore cannot restore
   * an obsolete transcript binding however the two completions land.
   */
  reportAgentSession(name: string, sessionPath: string): void {
    const held = this.sessionReports.get(name)
    // The same binding is already the latest request and still in flight:
    // nothing new to say. (The entry dies when its body settles, so a later
    // idempotent re-report of the same path goes out as ever.)
    if (held !== undefined && held.path === sessionPath) return
    // The successor supersedes (Sol r11 P1): the old child is killed, and
    // the old body's revision goes stale in the same synchronous stretch
    // that mints ours — a stale completion can no longer publish anything.
    held?.abort.abort()
    const rev = (this.sessionReportRevs.get(name) ?? 0) + 1
    this.sessionReportRevs.set(name, rev)
    const entry = { rev, path: sessionPath, abort: new AbortController() }
    this.sessionReports.set(name, entry)
    void this.reportAgentSessionAsync(name, sessionPath, rev, entry.abort.signal).finally(() => {
      if (this.sessionReports.get(name) === entry) this.sessionReports.delete(name)
    })
  }

  /**
   * The async body: resolve from cache, retry briefly across a cold window —
   * and before EVERY spawn, prove this is still the latest requested binding
   * (revision and signal both, Sol r11 P1): a superseded body must exit
   * without publishing, whether it sat mid-retry-sleep or never found a pane.
   */
  private async reportAgentSessionAsync(
    name: string,
    sessionPath: string,
    rev: number,
    signal: AbortSignal
  ): Promise<void> {
    // The retry cadence rides settleMs (tests shrink it): paneFromInventory
    // kicks the refresh on a stale/cold cache, and one publish interval is
    // all a live pane needs to appear.
    const retryMs = Math.min(this.settleMs, 1000)
    // A pane still being brought up is in no inventory yet: the tries below begin once it is.
    if (this.attaching.has(name)) await this.attachSettled(name)
    for (let attempt = 0; attempt < 5; attempt += 1) {
      if (signal.aborted || this.sessionReportRevs.get(name) !== rev) return
      const pane = this.paneFromInventory(name)
      if (pane) {
        try {
          await this.runAsync(
            [
              'pane', 'report-agent-session', pane.pane_id,
              '--source', 'cookrew',
              '--agent', pane.agent && pane.agent.length > 0 ? pane.agent : 'shell',
              '--agent-session-path', sessionPath
            ],
            3000,
            signal
          )
        } catch {
          // Best effort by contract — the binding re-reports on every attach.
        }
        return
      }
      await sleepUnref(retryMs)
    }
  }

  /**
   * Agent-to-agent ask, natively: herdr submits the prompt (its own paste and
   * submit handling) and blocks until the agent leaves 'working'. Replaces
   * the typed bracketed-paste + guessed-quiescence path for herdr panes.
   *
   * The registry check first: `agent prompt` fails on an unresolvable target,
   * and repairing registration is this backend's job, not the caller's.
   */
  async promptAgent(
    name: string,
    prompt: string,
    timeoutMs: number,
    signal?: AbortSignal
  ): Promise<'done' | 'submitted' | 'failed'> {
    // PRE-ABORTED (or shut down) is REFUSED before anything runs (Sol r11
    // P0-4): the canceller already owns the outcome, and 'failed' with no
    // spawn is the only answer that provably wrote nothing.
    if (this.opsClosed || signal?.aborted) return 'failed'
    // A boot in flight is still typing its own line into this pane: nothing else goes in before it is done.
    if (this.attaching.has(name)) {
      await this.attachSettled(name)
      if (this.opsClosed || signal?.aborted) return 'failed'
    }
    // Cached resolution + async registry check (Sol r10 P1): the delivery
    // leg forks nothing synchronously. A cold cache is an honest 'failed' —
    // the engine classifies it and retries — with the refresh already kicked.
    const pane = this.paneFromInventory(name)
    if (!pane) return 'failed'
    const op = this.openOp(signal)
    try {
      if (!(await this.agentResolvableAsync(pane.pane_id, op.signal))) return 'failed'
      // Revalidated AFTER the awaited resolution, in the same synchronous
      // stretch as the submission (Sol r11 P0-4): a cancellation that fired
      // while `agent get` ran must refuse HERE — the r10 shape sailed past
      // it into promptViaHerdr, and the prompt reached the pane anyway.
      if (op.signal.aborted) return 'failed'
      return await promptViaHerdr({
        session: this.session,
        configPath: this.configPath,
        target: pane.pane_id,
        timeoutMs,
        prompt,
        signal: op.signal
      })
    } finally {
      op.close()
    }
  }

  /**
   * Submission-acknowledgement mode: returns as soon as the prompt is IN,
   * without waiting out the turn — the short window a producer lease needs
   * to cover, nothing more (Sol r8). Ambiguity maps to 'submitted': the
   * do-not-retype rule applies exactly as in promptAgent.
   */
  async submitAgent(
    name: string,
    prompt: string,
    timeoutMs: number,
    signal?: AbortSignal
  ): Promise<'submitted' | 'failed'> {
    // Same discipline as promptAgent (Sol r10 P1): cached resolution, async
    // registry check, zero synchronous forks on the delivery leg — and the
    // same refusal-before-spawn on a pre-aborted signal (Sol r11 P0-4).
    if (this.opsClosed || signal?.aborted) return 'failed'
    // A boot in flight is still typing its own line into this pane: nothing else goes in before it is done.
    if (this.attaching.has(name)) {
      await this.attachSettled(name)
      if (this.opsClosed || signal?.aborted) return 'failed'
    }
    const pane = this.paneFromInventory(name)
    if (!pane) return 'failed'
    const op = this.openOp(signal)
    try {
      if (!(await this.agentResolvableAsync(pane.pane_id, op.signal))) return 'failed'
      // The awaited resolution is the round-11 gap: an interrupt, release or
      // retirement that fired while `agent get` ran left the controller
      // aborted but the leg marching on — the r10 shape then submitted the
      // cancelled brief anyway. Revalidate in the same synchronous stretch
      // as the submission; runCli's own pre-aborted refusal is the backstop.
      if (op.signal.aborted) return 'failed'
      return await submitViaHerdr({
        session: this.session,
        configPath: this.configPath,
        target: pane.pane_id,
        timeoutMs,
        prompt,
        signal: op.signal
      })
    } finally {
      op.close()
    }
  }

  /**
   * `signal` rides through to the `herdr agent wait` child (Sol r9 P1): a
   * terminal retired DURING the post-acknowledgement reply wait must be able
   * to kill that child now — the same abort seam submitAgent/promptAgent
   * already thread — instead of holding a stale session for the full ask
   * timeout. An aborted wait settles as false, which callers already treat
   * as "no answer".
   *
   * Pane resolution rides the BOUNDED ADMISSION INVENTORY (Sol r11 P1),
   * exactly as submitAgent's: the r10 shape ran paneFor → panes → readPanes,
   * a synchronous CLI fork on Electron main per acknowledged owner ask —
   * concurrent asks recreated a per-ask process storm on a user-facing IPC
   * path, uncancellable while the fork blocked. A truly cold cache answers
   * false (the caller falls back to the quiescence heuristic it always had)
   * while the kicked refresh warms; the signal is consulted before any
   * spawn, so a retired ask never starts the ten-minute wait child at all.
   */
  async waitUntilIdle(name: string, timeoutMs: number, signal?: AbortSignal): Promise<boolean> {
    if (this.opsClosed || signal?.aborted) return false
    const pane = this.paneFromInventory(name)
    if (!pane) return false
    const op = this.openOp(signal)
    try {
      return await waitForAgentState({
        session: this.session,
        configPath: this.configPath,
        target: pane.pane_id,
        timeoutMs,
        signal: op.signal
      })
    } finally {
      op.close()
    }
  }
}
