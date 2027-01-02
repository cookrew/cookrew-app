// Turn tracking model shared between main (TurnTracker) and renderer cards.
//
// A "turn" is one prompt→reply exchange with a code agent running inside a
// PTY. Agents are plain CLIs (claude/codex/...), so turn boundaries are
// derived from the byte streams: Enter on the input side starts a turn,
// output quiescence ends it. These helpers are pure so they can be unit
// tested without a PTY.

import type { TurnFailure } from './claude-failure'
import type { WaitChoice } from './wait-choice'

/**
 * 'waiting' is vibe-island's "needs attention": the turn is not finished,
 * the agent went quiet on a permission prompt / question menu.
 */
export type TurnPhase = 'idle' | 'thinking' | 'waiting' | 'replied'

/**
 * Phases in which an agent refuses to be copied/cut (SELECT-mode clipboard).
 * Only 'thinking' — the session file is actively being appended to, so a
 * clone would be neither the turn's before nor its after. 'waiting' is
 * DELIBERATELY copyable: the last completed turn is on disk and the clone
 * cuts there, exactly like a normal fork of a waiting agent.
 */
export const UNCOPYABLE_PHASES: ReadonlySet<TurnPhase> = new Set(['thinking'])

export interface TerminalActivity {
  terminalId: string
  /** True when the terminal runs an agent preset (non-empty command). */
  agent: boolean
  /**
   * Input is behind the turn in hand. A spinner in a booting pane reads as a turn
   * too, and nobody asked for that one (the tracker calls it a phantom).
   */
  asked?: boolean
  /**
   * PHASE ONLY, from the multiplexer — no local mirror stood behind this.
   *
   * A cold canvas has no PTY attached to anything, so the only thing known
   * about an agent is what herdr says it is doing. That is worth showing on a
   * card and worth nothing to a caller that needs a verified fact: `cookrew
   * status` refuses to answer from herdr on purpose, the board ranks a live
   * tail above a detector, and the clipboard/restore guards would rather read
   * a detached agent as not-working than block on a flapping detector. Absent
   * on every activity derived from a real screen.
   */
  mirrorless?: true
  /**
   * `lines` were read off the pane just now (main/pane-follow.ts), so this is
   * the card's screen, though still no verified turn. Only with `mirrorless`.
   */
  paneRead?: true
  phase: TurnPhase
  /**
   * How many waits this tracked terminal has entered: one more each time the
   * phase goes INTO 'waiting' (turn-tracker.ts · raiseWait). A second approval
   * in the same turn is a new wait; a menu redraw is not. Absent on activities
   * no screen stands behind (mirrorless).
   */
  waitSeq?: number
  /** Prompt that started the current turn, best-effort echo of typed input. */
  prompt: string | null
  /**
   * Typed-or-pasted input sitting UNSENT in the agent's input box (cleared
   * on submit) — lets cards render a dim "typing:" line. Null when empty.
   */
  pendingInput: string | null
  /**
   * `pendingInput` is what the person SENT: its Enter never took, so the words are
   * still in the agent's box (main/stuck-send.ts). The app's box takes them back.
   */
  unsent?: true
  /**
   * Summary lines: the live thinking tail while phase is 'thinking' (or the
   * pending question while 'waiting'), otherwise a cleaned viewport tail.
   */
  lines: string[]
  /**
   * The menu the agent waits on, read off its WHOLE screen while phase is
   * 'waiting' (shared/wait-choice.ts): `lines` is a 14-line tail, and a
   * question tool runs to 30 on a narrow pane. Null or absent: no menu read.
   */
  waitChoice?: WaitChoice | null
  /** Cleaned reply text once the current turn completed. */
  reply: string | null
  /** Structured at-a-glance view of the turn, parsed from the agent TUI. */
  glance: AgentGlance | null
  /**
   * Short local-model summary of what the current turn is doing (Sous).
   * Null until the first summary lands or when no local model is running.
   */
  title: string | null
  /** Completed turns recorded for this terminal (drives the card pager). */
  turnCount: number
  /**
   * Scrollback line where the LIVE turn began (checkpoint-ux item 2); null
   * outside a running turn. Same coordinate space as TurnRecord.scrollLine.
   */
  turnStartLine: number | null
  /**
   * The pane's CURRENT scroll position (scroll→step sync): tmux
   * scroll_position — lines scrolled UP from the live bottom while in
   * copy-mode (0 = at bottom but still browsing) — null when live/at tail.
   * Refreshed on the normal activity push cadence, no dedicated channel.
   */
  scrollRow: number | null
  /**
   * Live-tail boundary (unified-scroll item 1): buffer lines FROM THE
   * BOTTOM making up the latest task tail. The renderer clips the idle TUI
   * to the last `tailLines` lines when phase is replied/idle; null = no
   * clipping (turn running, or no completion line found).
   */
  tailLines: number | null
  /**
   * The pane's CURRENT monotonic scroll base (tmux history_size). Converts
   * checkpoint anchors to live coordinates: a checkpoint sits
   * (scrollBase - record.scrollLine) lines above the live bottom — the same
   * units as scrollRow. Null without tmux.
   */
  scrollBase: number | null
  /** Epoch ms when the current turn started; null outside a turn. */
  turnStartedAt: number | null
  /** Start of the exchange that supplied a completed reply, when known. */
  replyStartedAt?: number
  /** Why the agent's last turn failed, while it rests on it (TurnRecord.failure). */
  failure?: TurnFailure
  /**
   * The dispatch whose answer the CURRENT armed stamp awaits, when work
   * arrived over the API — the card wears it so a running dispatch is
   * visible on the product surface, not only in a ledger.
   */
  dispatchId: string | null
  updatedAt: number
}

/**
 * One completed prompt→reply exchange, kept per terminal so cards can page
 * back through past turns and fork new agents from any of them. `index` is
 * 1-based and monotonic — it stays stable even after old records are capped
 * away, so "turn 7" always means the same exchange.
 */
/** Words handed to the agent inside a running turn, and when. */
export interface AbsorbedPrompt {
  readonly words: string
  readonly at: number
}

export interface TurnRecord {
  index: number
  prompt: string
  reply: string
  /** Sous title captured when the turn completed, if one was generated. */
  title?: string
  /**
   * Session message uuid of the prompt entry that started this turn — the
   * exact binding to the Claude session file. Present only for
   * session-derived records; absent for scrape-based turns (non-Claude
   * agents, or before a session file exists). Fork cutoff and title
   * carryover key on this when set.
   */
  uuid?: string
  startedAt: number
  endedAt: number
  /**
   * Epoch ms when the user viewed this result (acknowledge-on-view). Absent
   * = unread: a restart restores the LAST record's unread state as
   * TURN COMPLETE instead of silently dropping it to READY.
   */
  seenAt?: number
  /**
   * The parser has POSITIVE evidence this exchange is over: a next user
   * message exists past it, or the harness wrote an explicit end-of-turn
   * marker (Claude: stop_reason "end_turn", or its record of a stop or of a
   * model error). Absent/false = the turn may
   * still be running — an assistant text block followed by a tool call
   * looks exactly like a finished reply until the tool result lands.
   * Billing-grade consumers (dispatch completion) must require true;
   * cheap-recoverable ones (drain) must not.
   */
  final?: boolean
  /**
   * HOW the exchange ended, from the harness's own terminal marker (Sol r3
   * P1 — native failure markers must close a dispatch honestly, not strand
   * it until the sweep). Set ONLY on final records, and ONLY when the
   * harness wrote an unsuccessful ending: codex `turn_aborted` →
   * 'interrupted'; pi `stopReason: 'aborted'` → 'interrupted',
   * 'error'/'length' → 'failed'. SUCCESSFUL finality leaves this ABSENT —
   * absent-on-a-final-record means done, which keeps every historical ledger
   * row (none of which carry the field) reading as the success it was, and
   * matches the tracker's absent-final-is-done treatment. Claude's own
   * "[Request interrupted by user…]" line → 'interrupted', and its record of a
   * model error it gave up on (`isApiErrorMessage`) → 'failed'.
   * Quiet is still non-terminal; only positive native evidence lands here.
   */
  outcome?: 'done' | 'failed' | 'interrupted'
  /** Why a failed turn failed, when the harness's own record says (claude-failure.ts). Only beside outcome 'failed'. */
  failure?: TurnFailure
  /**
   * WHAT REACHED THE AGENT INSIDE THIS TURN, PROVED (shared/turn-inputs.ts).
   * `single`: its session lines show it is one prompt's own exchange, closed
   * by Claude. `mixed`: something else reached or followed it (queued words,
   * any attachment, a reopened turn, a merged resend, a line nobody can read).
   * ABSENT: not known — not proved, not shown foreign, a parser that does not
   * prove it (every harness but Claude), a scraped turn, a record from before
   * this field. A reader that must not show an answer to someone else's words
   * accepts `single` and nothing else.
   */
  inputs?: 'single' | 'mixed'
  /**
   * WORDS THE AGENT TOOK IN WHILE THIS TURN RAN (shared/session-turns.ts).
   * Typed while it worked, they open no turn: Claude Code hands them over at
   * the next tool boundary and no user record repeats them. Kept as written
   * and with the time of the handover, so a dispatch whose brief went in this
   * way is answered by this turn's end (turn-tracker.ts). This machine's own
   * fact, like `inputs`: no page reads it. Absent when there were none.
   */
  absorbed?: readonly AbsorbedPrompt[]
  /**
   * Scrollback anchor where this checkpoint began (checkpoint-ux item 2,
   * re-stamped after the Magpie degenerate-offset finding): tmux history_size
   * at turn start — lines scrolled into scrollback so far. Rises with each
   * turn while the session's history grows, so it orders checkpoints reliably;
   * it is NOT unbounded, though — history_size saturates at the tmux
   * history-limit (50k lines), after which the oldest lines are trimmed and
   * anchors older than the window become stale (they map above the top).
   * Convert with activity.scrollBase: the checkpoint sits (scrollBase -
   * scrollLine) lines above the live bottom (same units as scrollRow /
   * copy-mode positions), clamped at 0. Non-tmux fallback: headless screen
   * line count. Absent when the tracker never saw the turn start.
   */
  scrollLine?: number
}

/**
 * COOKREW'S OWN ANNOTATIONS on a checkpoint — the fields above that no other
 * system has or could reconstruct.
 *
 * A TurnRecord mixes two things with different owners. The conversation
 * (prompt, reply, timing, and the `uuid` that binds it to the session file) is
 * already owned by the harness transcript; the ledger only keeps a copy of it.
 * These three are ours alone: a Sous recap, whether the user has looked at the
 * result, and where the turn started in scrollback. Losing the ledger loses
 * nothing permanently — losing these loses read state and every recap.
 *
 * They are stored apart from the conversation and merged back on read, so this
 * split is invisible above main/turn-store.ts (see main/turn-annotations.ts for
 * the file, and why it is rewritten whole rather than appended).
 */
export interface TurnAnnotation {
  title?: string
  seenAt?: number
  scrollLine?: number
}

/** True when there is anything worth persisting for this checkpoint. */
export function hasAnnotation(annotation: TurnAnnotation): boolean {
  return (
    annotation.title !== undefined ||
    annotation.seenAt !== undefined ||
    annotation.scrollLine !== undefined
  )
}

/**
 * Split a record into the conversation half (what the transcript owns) and
 * Cookrew's half. Absent fields are left absent rather than set to undefined,
 * so the conversation line serializes byte-identically to a record that never
 * carried an annotation at all.
 */
export function splitAnnotation(record: TurnRecord): {
  conversation: TurnRecord
  annotation: TurnAnnotation
} {
  const { title, seenAt, scrollLine, ...conversation } = record
  const annotation: TurnAnnotation = {}
  if (title !== undefined) annotation.title = title
  if (seenAt !== undefined) annotation.seenAt = seenAt
  if (scrollLine !== undefined) annotation.scrollLine = scrollLine
  return { conversation, annotation }
}

/**
 * Put an annotation back onto a conversation record. The annotation wins where
 * it has a value; anything it lacks keeps whatever the record carried, which is
 * what lets a pre-split file — annotations still inline on the line — read back
 * unchanged before it has ever been rewritten.
 */
export function mergeAnnotation(
  record: TurnRecord,
  annotation: TurnAnnotation | undefined,
): TurnRecord {
  if (annotation === undefined || !hasAnnotation(annotation)) return record
  const merged: TurnRecord = { ...record }
  if (annotation.title !== undefined) merged.title = annotation.title
  if (annotation.seenAt !== undefined) merged.seenAt = annotation.seenAt
  if (annotation.scrollLine !== undefined) merged.scrollLine = annotation.scrollLine
  return merged
}

/**
 * History is NOT capped: every checkpoint an agent has ever produced is kept,
 * so `turnCount` and the rail agree with reality. This is affordable because
 * the store appends one line per turn instead of rewriting the file (see
 * main/turn-store.ts) — the rewrite is what forced a cap in the first place.
 *
 * Kept as a named window for callers that want "the recent end" without
 * loading everything: TurnTracker attaches with this many in memory and pages
 * older ones from disk on demand.
 */
export const TURN_TAIL_WINDOW = 200

/**
 * Cap on ONE paged fetch. pageTurns returns FULL prompt/reply bodies, so an
 * unbounded page would ship an entire history across the wire to draw one
 * screen.
 */
export const MAX_TURN_PAGE = 100

/**
 * Synthetic prompt for turns the tracker's self-healing opened without ever
 * seeing a typed prompt (tmux reattach, missed turn start). History rows
 * then read "(recovered turn)" instead of an impossible empty prompt.
 */
export const RECOVERED_PROMPT_LABEL = '(recovered turn)'

/**
 * A raw typed slash command (`/rewind`, `/clear`, `/model opus`) — a UI
 * action, not a conversational prompt. The session file records these as
 * commands (isNoisePrompt filters them; the chat shows them as command lines),
 * so a scrape turn must not mint a checkpoint for one either, or the checkpoint
 * list drifts from the session 1:1. A command that asks the model for a turn
 * (/goal <objective>, a skill) IS a checkpoint in the file, and the reconcile
 * adds it. Excludes filesystem paths (`/tmp/x` has a second slash), uppercase
 * roots (`/Users`) and mid-line slashes. A false positive on a real prompt
 * that opens `/word …` is self-corrected on reconcile — the session keeps it
 * (with a uuid) and it is re-added.
 */
export function isCommandPrompt(text: string): boolean {
  return /^\/[a-z][a-z0-9-]*(\s|$)/.test(text.trim())
}

/**
 * Slash commands that only drive the agent's own UI (a picker, a screen, a
 * quit) and never run a model turn. A turn is never opened for these; every
 * other command (/compact, a skill like /code-review, /init) can do real
 * work and is judged by what it printed when it ends.
 */
const UI_COMMANDS = new Set([
  'add-dir', 'agents', 'bug', 'clear', 'config', 'context', 'cost', 'doctor', 'effort', 'exit', 'export', 'fast',
  'feedback', 'help', 'hooks', 'ide', 'login', 'logout', 'mcp', 'memory', 'model', 'output-style', 'permissions',
  'plugin', 'privacy-settings', 'quit', 'release-notes', 'resume', 'rewind', 'skills', 'status', 'statusline',
  'terminal-setup', 'theme', 'upgrade', 'usage', 'vim'
])

export function isUiCommand(text: string): boolean {
  const m = /^\/([a-z][a-z0-9-]*)(\s|$)/.exec(text.trim())
  return m !== null && UI_COMMANDS.has(m[1])
}

/** Normalized prompt key for phantom-echo matching (mirrors the fork matcher). */
function phantomPromptKey(prompt: string): string {
  return prompt.trim().replace(/\s+/g, ' ').toLowerCase().slice(0, 48)
}

/**
 * Remove PTY split-echo phantoms: a record with NO uuid whose prompt matches
 * an ADJACENT uuid-carrying record is a scrape duplicate of a real turn. Only
 * a session-backed record carries a uuid, and the session file holds each
 * real prompt once, so a uuid-less twin sitting next to its uuid original is
 * an echo — drop it, carrying its title/seenAt onto the surviving uuid record
 * where that one lacks them. Genuine repeated prompts are spared (each real
 * repeat has its own session uuid), and an all-uuid-less history (Codex / no
 * session file) is returned untouched — no uuid anchor, nothing to dedupe.
 */
export function dedupePhantomEchoes(records: TurnRecord[]): TurnRecord[] {
  const drop = new Set<number>()
  const enrich = new Map<number, { title?: string; seenAt?: number }>()
  records.forEach((r, i) => {
    if (r.uuid) return
    const key = phantomPromptKey(r.prompt)
    for (const j of [i - 1, i + 1]) {
      const neighbor = records[j]
      if (!neighbor || !neighbor.uuid || phantomPromptKey(neighbor.prompt) !== key) continue
      drop.add(i)
      const e = enrich.get(j) ?? {}
      if (neighbor.title === undefined && r.title !== undefined && e.title === undefined) {
        e.title = r.title
      }
      if (neighbor.seenAt === undefined && r.seenAt !== undefined && e.seenAt === undefined) {
        e.seenAt = r.seenAt
      }
      enrich.set(j, e)
      break
    }
  })
  if (drop.size === 0) return records
  return records
    .map((r, i) => {
      const e = enrich.get(i)
      return e && (e.title !== undefined || e.seenAt !== undefined) ? { ...r, ...e } : r
    })
    .filter((_, i) => !drop.has(i))
}

/**
 * Prompt echo painted by agent TUIs at turn start ("> fix the bug"). Menu
 * rows ("❯ 1. Yes") are excluded so approval menus never read as prompts.
 */
const PROMPT_ECHO_RE = /^\s*[>❯]\s+(\S.*)$/
const MENU_ROW_RE = /^\d+\.\s/

/**
 * Best-effort prompt recovery for a turn the tracker never saw typed (tmux
 * reattach, missed capture): the most recent prompt echo in the rendered
 * transcript. Null when nothing plausible is on screen.
 */
export function extractPromptEcho(lines: string[]): string | null {
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const m = PROMPT_ECHO_RE.exec(lines[i])
    if (m && !MENU_ROW_RE.test(m[1])) return m[1].trim()
  }
  return null
}

/**
 * 0-based scrollback line where a turn beginning at this snapshot starts:
 * the snapshot's line count, ignoring one trailing newline (fresh output
 * lands on the line AFTER a newline-terminated buffer, ON a partial line).
 */
export function scrollLineOf(snapshot: string): number {
  const trimmed = snapshot.endsWith('\n') ? snapshot.slice(0, -1) : snapshot
  return trimmed.length === 0 ? 0 : trimmed.split('\n').length
}

/** Paged window over a turn history (context-view v2 transcript layer). */
export interface TurnPageRequest {
  /** Start BLOCK INDEX (0-based, oldest-first). Omitted → tail window. */
  offset?: number
  /** Window size; defaults to 20, capped at MAX_TURN_PAGE. */
  limit?: number
  /** Center the window on the record with this TurnRecord.index (wins over
   *  offset — the checkpoint-click fetch). Unknown index → tail window. */
  aroundIndex?: number
  /**
   * IDENTITY-keyed scroll-up cursor (review BLOCK 2): the `limit` records
   * whose TurnRecord.index is OLDER than this. Wins over offset; survives
   * caps and renumbering where array offsets do not.
   */
  beforeIndex?: number
}

export interface TurnPage {
  turns: TurnRecord[]
  /** Full history length — sizes the transcript virtualizer. */
  total: number
  /** Actual start block index of `turns` (blockIndex of turns[i] = offset+i). */
  offset: number
}

const TURN_PAGE_DEFAULT_LIMIT = 20

/**
 * Slice a paged window out of a history. Pure: the transcript layer's only
 * fetch primitive — records carry FULL prompt/reply bodies, no excerpting.
 */
/**
 * A turn as a page or a caller receives it: without `inputs`, which is this
 * machine's own safety fact (the room's reply correlation, room-ask.ts) and
 * not something any page reads, and without `absorbed`, the dispatch closer's.
 * The stream reader never carries them, so every route answers the same bytes
 * whichever reader it is served from.
 */
export function wireTurns(history: readonly TurnRecord[]): TurnRecord[] {
  return history.map((record) => {
    if (record.inputs === undefined && record.absorbed === undefined) return record
    const { inputs: _inputs, absorbed: _absorbed, ...wire } = record
    return wire
  })
}

export function pageTurns(history: TurnRecord[], request: TurnPageRequest = {}): TurnPage {
  const total = history.length
  const limit = Math.max(1, Math.min(request.limit ?? TURN_PAGE_DEFAULT_LIMIT, MAX_TURN_PAGE))
  if (total === 0) return { turns: [], total: 0, offset: 0 }

  if (request.beforeIndex !== undefined) {
    const older = history.filter((t) => t.index < (request.beforeIndex as number))
    const start = Math.max(0, older.length - limit)
    return { turns: older.slice(start), total, offset: start }
  }
  const anchor =
    request.aroundIndex !== undefined
      ? history.findIndex((t) => t.index === request.aroundIndex)
      : -1
  if (anchor < 0 && request.aroundIndex === undefined && request.offset !== undefined) {
    // Explicit range: honor the requested offset exactly — a window past the
    // end comes back SHORT rather than shifted, so a virtualizer never
    // receives duplicate blocks it already holds.
    const start = Math.max(0, Math.min(request.offset, total))
    return { turns: history.slice(start, start + limit), total, offset: start }
  }
  // Tail / centered windows back-shift to fill the limit.
  const start = anchor >= 0 ? anchor - Math.floor((limit - 1) / 2) : total - limit
  const clamped = Math.max(0, Math.min(start, Math.max(0, total - limit)))
  return { turns: history.slice(clamped, clamped + limit), total, offset: clamped }
}

/**
 * Append a completed turn immutably, assigning the next index. Nothing is
 * dropped: `index` is monotonic and stable, so it stays a truthful count of
 * everything the agent has ever done. `max` is retained for callers that want
 * a bounded working set (tests, previews); it defaults to unbounded.
 */
export function appendTurnRecord(
  history: TurnRecord[],
  turn: Omit<TurnRecord, 'index'>,
  max = Number.POSITIVE_INFINITY,
): TurnRecord[] {
  const index = (history[history.length - 1]?.index ?? 0) + 1
  const next = [...history, { ...turn, index }]
  return next.length > max ? next.slice(next.length - max) : next
}

/** Vibe-island style glance: status verb, recent tools, latest message. */
export interface AgentGlance {
  /** Live spinner/status line, e.g. "Cerebrating… (34s · ↓ 2.1k tokens)". */
  status: string | null
  /** Recent tool invocations this turn, oldest→newest (max 3). */
  tools: string[]
  /** Latest assistant message text (may still be streaming). */
  message: string | null
}

/**
 * Room for a whole brief: a prompt cut short never matches its transcript
 * record, so the chat showed the cut prompt beside the whole one.
 */
const MAX_PROMPT_BUFFER = 64_000

/**
 * Terminal input escape sequences: CSI with optional private prefix
 * (cursor keys, bracketed paste markers, SGR mouse reports like
 * `\x1b[<0;39;37M`) and SS3 (application-mode cursor keys). The full CSI
 * shape (parameter bytes, then intermediate bytes, then a final byte): a
 * terminal's reply to a mode query (DECRPM, `\x1b[?1016;2$y`) carries a `$`,
 * and without it the reply landed in the prompt buffer as `[?1016;2$y`.
 */
const CSI_RE = /\x1b(?:\[[0-?]*[ -/]*[@-~]|O[@-~])/g

/**
 * OSC sequences (window title, color set/query). Under tmux, a GUI xterm
 * answering tmux's OSC 10/11 color *queries* injects the response
 * (`]11;rgb:1414/1111/0a0a`) back into the input stream, which would
 * otherwise land in the prompt buffer. OSC_RE matches complete sequences;
 * OSC_COLOR_REMNANT_RE mops up responses whose leading ESC was split across
 * chunks (so only the `]1x;rgb:…` tail remains).
 */
const OSC_RE = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g

/**
 * String sequences (DCS ESC P, APC ESC _, PM ESC ^, SOS ESC X … ST), on the
 * INPUT side: a terminal's answer to a query (XTVERSION
 * `\x1bP>|libghostty 1.2\x1b\\`, DECRQSS, a kitty graphics reply
 * `\x1b_Gi=31;OK\x1b\\`) rides the same stream as a keystroke. The native
 * app's LIVE view (libghostty) answers the queries an agent asks at its start,
 * and the answers read as typed words, `P>|libghostty\_Gi=31;OK\`, which the
 * prompt box then took for words typed in LIVE.
 */
const STRING_SEQ_RE = /\x1b[P_^X][^\x07\x1b]*(?:\x07|\x1b\\)/g
const OSC_COLOR_REMNANT_RE = /\x1b?\]1[01];rgb:[0-9a-fA-F/]+\\?/g

/**
 * The cookrew tmux status bar line. status-left is
 * '#[bold] cookrew · #S #[nobold] ', but status-left-length defaults to 10 —
 * exactly the width of ' cookrew ·'. tmux truncates there, dropping the
 * session name AND the space after the separator, so the window list runs
 * straight on and the row reads ' cookrew ·1:node*'. Match the separator
 * followed by anything, so both the truncated and untruncated forms strip.
 */
const TMUX_STATUS_RE = /^\s*cookrew ·/

/** Strip terminal control noise that would otherwise pollute turn text. */
export function stripTermNoise(text: string): string {
  return text.replace(OSC_RE, '').replace(OSC_COLOR_REMNANT_RE, '')
}

export interface PromptFeed {
  buffer: string
  /** Lines submitted with Enter during this feed, in order. */
  submitted: string[]
  /** True while a bracketed paste is open (ESC[200~ seen, no ESC[201~ yet). */
  inPaste: boolean
  /**
   * Trailing bytes withheld because they might be the START of a paste
   * marker split across chunks — prepend to the next feed. Without this, a
   * split ESC[200~ degrades pasted text to "typed" and a CR inside it
   * submits a phantom prompt (attachment-path mispair defect).
   */
  held: string
}

/**
 * What a typed LF does. A shell runs its line on one; an agent's input box
 * reads it as Ctrl+J, a new line (Claude, Codex, OpenCode, Pi), and only a CR
 * submits. The app's prompt box types a draft's line breaks as LF, so read as
 * Enter each edit of a draft of several lines became a prompt nobody sent
 * (owner, 2026-12-23).
 */
export type LineFeedKey = 'enter' | 'newline'

/** Bracketed-paste markers, matched BEFORE the CSI strip would eat them. */
const PASTE_OPEN = '\x1b[200~'
const PASTE_CLOSE = '\x1b[201~'

/**
 * Length of the longest PROPER prefix of a paste marker that `data` ends
 * with (both markers share '\x1b[20'). 0 when the tail can't be a marker.
 */
function trailingMarkerPrefixLen(data: string): number {
  for (let len = Math.min(5, data.length); len >= 1; len -= 1) {
    const tail = data.slice(data.length - len)
    if (PASTE_OPEN.startsWith(tail) || PASTE_CLOSE.startsWith(tail)) return len
  }
  return 0
}

/**
 * Bytes inside a bracketed paste are literal prompt text, exactly as agent
 * TUIs treat them: CR/LF become newlines in the buffer — never submits —
 * and other control bytes are dropped.
 */
function appendPastedText(buffer: string, segment: string): string {
  const text = stripTermNoise(segment)
    .replace(CSI_RE, '')
    .replace(/\r\n?/g, '\n')
    .split('')
    .filter((char) => char === '\n' || char === '\t' || (char >= ' ' && char !== '\x7f'))
    .join('')
  return (buffer + text).slice(0, MAX_PROMPT_BUFFER)
}

/**
 * Keystrokes outside a paste: Enter submits, backspace edits, ctrl-c/u clears.
 * Shift+Enter arrives as ESC+CR (the TUI insert-newline binding) and appends a
 * literal newline — one REAL Enter = one submit = one checkpoint (1:1 spec).
 * A bare LF is what `lineFeed` says it is (LineFeedKey).
 */
function feedTypedSegment(buffer: string, segment: string, lineFeed: LineFeedKey): { line: string; submitted: string[] } {
  const submitted: string[] = []
  let line = buffer
  const plain = stripTermNoise(segment).replace(STRING_SEQ_RE, '').replace(CSI_RE, '')
  for (let i = 0; i < plain.length; i += 1) {
    const char = plain[i]
    if (char === '\x1b' && (plain[i + 1] === '\r' || plain[i + 1] === '\n')) {
      line = line.length < MAX_PROMPT_BUFFER ? line + '\n' : line
      i += 1
    } else if (char === '\n' && lineFeed === 'newline') {
      line = line.length < MAX_PROMPT_BUFFER ? line + '\n' : line
    } else if (char === '\r' || char === '\n') {
      submitted.push(line.trim())
      line = ''
    } else if (char === '\x7f' || char === '\b') {
      // One character, as the agent's box deletes it: an emoji is two UTF-16 units.
      line = line.slice(0, (line.codePointAt(line.length - 2) ?? 0) > 0xffff ? -2 : -1)
    } else if (char === '\x03' || char === '\x15') {
      line = ''
    } else if (char >= ' ' && char !== '\x1b') {
      line = line.length < MAX_PROMPT_BUFFER ? line + char : line
    }
  }
  return { line, submitted }
}

/**
 * Accumulate typed input into a prompt line, best effort. Handles Enter
 * (submit), backspace, ctrl-c/ctrl-u (clear) and strips escape sequences.
 * Bracketed pastes buffer their content verbatim without ever submitting;
 * `inPaste` carries the open-paste state across chunks, since the close
 * marker may arrive in a different chunk than the pasted content.
 */
export function feedPromptBuffer(
  buffer: string,
  data: string,
  inPaste = false,
  held = '',
  lineFeed: LineFeedKey = 'enter',
): PromptFeed {
  const submitted: string[] = []
  let line = buffer
  let pasting = inPaste
  let rest = held + data
  // Withhold a trailing partial marker until the next chunk completes it.
  const partial = trailingMarkerPrefixLen(rest)
  const heldOut = partial > 0 ? rest.slice(rest.length - partial) : ''
  if (partial > 0) rest = rest.slice(0, rest.length - partial)
  while (rest.length > 0) {
    const marker = pasting ? PASTE_CLOSE : PASTE_OPEN
    const at = rest.indexOf(marker)
    const segment = at === -1 ? rest : rest.slice(0, at)
    rest = at === -1 ? '' : rest.slice(at + marker.length)
    if (pasting) {
      line = appendPastedText(line, segment)
    } else {
      const fed = feedTypedSegment(line, segment, lineFeed)
      line = fed.line
      submitted.push(...fed.submitted)
    }
    if (at !== -1) pasting = !pasting
  }
  return { buffer: line, submitted, inPaste: pasting, held: heldOut }
}

/** Lines that are pure TUI chrome: box drawing, rules, empty input boxes. */
const CHROME_RE = /^[\s─▔▁│┃╭╮╰╯┌┐└┘═║━┏┓┗┛┠┨┝┥├┤]+$/
const INPUT_BOX_RE = /^\s*[│┃]\s*>?\s*[│┃]?\s*$/
const STATUS_RE =
  /esc to interrupt|\? for shortcuts|bypass(?:ing)? permissions|shift\+tab to cycle|for agents\b/i
/** A numbered row is a menu's or a reply's own words, whatever they say: "1. Yes, and switch to BYPASS PERMISSIONS". */
const NUMBERED_ROW_RE = /^\s*[❯›>▶►]?\s*\d{1,2}[.)]\s/

/**
 * The pi/ifunk TUI closes with two status rows below its input box, and they
 * are the LAST lines on screen — so a card falling back to the screen tail
 * showed the meter instead of the agent's last words.
 *
 * METER: the context gauge, "?/128k (auto)" or "75.8%/128k (auto)". Anchored
 * on "<something>/<n>k (auto)" so prose containing "(auto)" or "128k" alone
 * survives.
 * CWD: the row above it — "~/workspace/cookrew-dev (some-branch)" in a repo,
 * a bare "/private/tmp" outside one. A bare path is ordinary output (a glob
 * hit, a pwd, a file reference), so the path shape alone is NOT enough:
 * it only counts as chrome when the meter is on the very next line.
 */
const AGENT_METER_RE = /\S*\/\d+k\s+\(auto\)/
const AGENT_CWD_RE = /^\s*[~/]\S*(?:\s+\([^)]+\))?\s*$/
/** A TUI's own timing line ("Took 0.0s", on the box's board): no words of the agent's. */
const TOOK_RE = /^\s*Took \d+(?:\.\d+)?s\s*$/

/**
 * Reduce raw appended terminal text to displayable summary lines: drop TUI
 * frames, status bars (the tmux one and the agent's own), OSC noise and blank
 * runs while keeping the actual content.
 */
export function cleanTurnLines(text: string): string[] {
  const lines = stripTermNoise(text)
    .split('\n')
    .map((l) => l.replace(/\s+$/g, ''))
  const kept = lines.filter(
    (l, i) =>
      !CHROME_RE.test(l) &&
      !INPUT_BOX_RE.test(l) &&
      (!STATUS_RE.test(l) || NUMBERED_ROW_RE.test(l)) &&
      !TMUX_STATUS_RE.test(l) &&
      !AGENT_METER_RE.test(l) &&
      !TOOK_RE.test(l) &&
      !(AGENT_CWD_RE.test(l) && AGENT_METER_RE.test(lines[i + 1] ?? '')),
  )
  return kept.reduce<string[]>((acc, line) => {
    if (line === '' && acc[acc.length - 1] === '') return acc
    return [...acc, line]
  }, [])
}

/** Last `n` lines, without leading blanks. */
export function tailLines(lines: string[], n: number): string[] {
  const tail = lines.slice(-n)
  const firstContent = tail.findIndex((l) => l !== '')
  return firstContent <= 0 ? tail : tail.slice(firstContent)
}

/**
 * Signatures of agent TUIs blocked on the human: permission approvals,
 * numbered choice menus, y/n confirms. Checked against the tail of a turn
 * that just went quiet to distinguish 'waiting' from 'replied'.
 */
const ATTENTION_RES = [
  /do you want|would you like|proceed\?/i,
  /enter to confirm|esc to cancel|press enter/i,
  /\(y\/n\)|\[y\/n\]/i,
  /^\s*[❯>]?\s*\d+\.\s+(yes|no|allow|deny|approve|reject)\b/i,
  /allow this|grant access|permission request|needs your approval/i,
  /waiting for (your )?(input|approval|response)/i,
]

/**
 * Claude at its usage limit goes on by itself once the limit resets, and says so under its box with
 * "Continuing automatically at 9:55pm · esc to cancel" (2.1.358). That is a notice, not a question: it
 * read "needs you" until the reset. On a narrow pane the last words wrap to a line of their own.
 */
const GOES_ON_BY_ITSELF = /^\s*continuing (automatically at .{3,24}|shortly) ·\s*(esc to cancel)?\s*$/i
const goesOnByItself = (lines: readonly string[], i: number): boolean => {
  const notice = GOES_ON_BY_ITSELF.exec(lines[i])
  if (notice) return notice[2] !== undefined
  return /^\s*esc to cancel\s*$/i.test(lines[i]) && i > 0 && GOES_ON_BY_ITSELF.test(lines[i - 1])
}

/** Letters and digits alone: a line of a reply as it was written, and as a pane shows it (marked down, indented, wrapped). */
const wordsOnly = (text: string): string => text.replace(/\]\([^)\s]*\)/g, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')

/**
 * True when the quiet tail looks like a question the agent is blocked on. `reply` is the closing
 * reply of a turn the agent's own file has ended: its lines are said, not asked, however much
 * "4. Yes, done" looks like a menu's row (2026-12-25).
 */
export function detectAttention(lines: string[], reply = ''): boolean {
  const asking = lines.slice(-10).filter((line, i, tail) => ATTENTION_RES.some((re) => re.test(line)) && !goesOnByItself(tail, i))
  if (asking.length === 0 || reply === '') return asking.length > 0
  const said = wordsOnly(reply)
  return asking.some((line) => !said.includes(wordsOnly(line)))
}

/** Spinner glyphs used by Claude Code / Codex style TUI status lines. */
const SPINNER_LINE_RE = /^\s*[✻✽✳✢✶✦✺✹✸✷·∗*+]\s+(\S.*)$/
/**
 * A spinner line counts as a status when it carries progress chrome:
 * ellipsis, elapsed time ("Baked for 1m 6s"), or token counts.
 */
const STATUS_HINT_RE = /…|esc to interrupt|tokens|\b\d+m?\s?\d*s\b/i
/** ⏺ entry: either Tool(args…) or a plain assistant message. */
const ENTRY_RE = /^\s*[⏺●○]\s+(.*)$/
/**
 * Codex reply glyph: a bullet at COLUMN 0 (`• CODEX-QA-BRAVO`). Column-0 only
 * so an INDENTED Claude bullet list ("  • item") is never mistaken for a
 * reply. Codex echoes prompts with `›` (handled as a marker, never content).
 */
const CODEX_REPLY_RE = /^•\s+(.*)$/
const TOOL_RE = /^([A-Z][\w-]*)\((.*)$/
/**
 * A RUNNING tool's header with its dot blinked off. Claude Code blinks the ⏺
 * of the call in flight, so half the reads see "  Bash(…)" where the dot sat
 * (owner 12-10: the tool line came and went, the row jumping). Column 2 only,
 * and only with its ⎿ result under it (see blinkedToolAt), so a reply's
 * indented line that happens to start "Foo(" is never taken for a call.
 */
const BLINKED_TOOL_RE = /^ {2}([A-Z][\w-]*\(.*)$/
/** A tool header's wrapped continuation: deeper than the header's column. */
const TOOL_WRAP_RE = /^ {3,}\S/
const RESULT_RE = /^\s*⎿/

/** The call a dotless header at i opens: its ⎿ follows, past wrapped lines only. */
function blinkedToolAt(lines: readonly string[], i: number): string | null {
  const m = BLINKED_TOOL_RE.exec(lines[i])
  if (!m) return null
  for (let j = i + 1; j < lines.length && j <= i + 8; j += 1) {
    if (RESULT_RE.test(lines[j])) return m[1]
    if (!TOOL_WRAP_RE.test(lines[j])) return null
  }
  return null
}
const MARKER_RE = /^\s*([⏺●○⎿✻✽✳✢✶✦✺✹✸✷>›│┃╭╰]|[·∗*+]\s)/

/** The first row of Claude's agents list: the session itself, marked or not. */
const AGENTS_MAIN_ROW_RE = /^\s*[⏺●○◯]\s+main$/
/**
 * Any other row of it: the same marks, the agent's name, then a column gap
 * before what it is doing ("tdd-guide  … 5m 25s · ↓ 955.6k tokens",
 * "general-purpose  Calling time.sleep in python3      2m 0s · ↓ 25.2k tokens",
 * "general-purpose  waiting on 1 shell · Sleep four minutes · since 7:52 AM").
 * An entry of the transcript ("⏺ Bash(git status)") has no such gap.
 */
const AGENTS_ROW_RE = /^\s*[⏺●○◯]\s+\S+\s{2,}\S/

/**
 * The lines without CLAUDE'S AGENTS LIST, which it draws under the prompt
 * while background agents run (2.1.332):
 *
 *   ⏺ main
 *   ◯ tdd-guide  … 5m 25s · ↓ 955.6k tokens
 *
 * Its `⏺ main` row has the shape of a reply, and as the last one on the screen
 * it was read as what the agent last said (owner, 2026-12-02). A list is the
 * END of the text: the `main` row, then nothing but agent rows, at least
 * one. A reply that only says "main" has no such rows under it.
 */
export function withoutAgentsList(lines: readonly string[]): string[] {
  let rows = 0
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i]
    if (line.trim() === '') continue
    if (AGENTS_MAIN_ROW_RE.test(line)) return rows > 0 ? lines.slice(0, i) : [...lines]
    if (!AGENTS_ROW_RE.test(line)) break
    rows += 1
  }
  return [...lines]
}

/**
 * Parse an agent TUI transcript slice (the raw current-turn delta) into the
 * vibe-island style glance: latest status verb, latest tool call, latest
 * assistant message. Best effort — anything unmatched stays null.
 */
export function parseAgentGlance(text: string): AgentGlance {
  const lines = withoutAgentsList(text.split('\n').map((l) => l.replace(/\s+$/g, '')))

  let status: string | null = null
  for (const line of lines.slice(-15).reverse()) {
    const m = SPINNER_LINE_RE.exec(line)
    if (m && STATUS_HINT_RE.test(m[1])) {
      status = m[1]
      break
    }
  }

  const tools: string[] = []
  let message: string | null = null
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const entry = ENTRY_RE.exec(lines[i]) ?? CODEX_REPLY_RE.exec(lines[i])
    const body = entry ? entry[1].trim() : blinkedToolAt(lines, i)
    if (body === null) continue
    if (TOOL_RE.test(body)) {
      if (tools.length < 3) tools.unshift(body.length > 120 ? `${body.slice(0, 119)}…` : body)
      continue
    }
    if (message !== null || body.length === 0) continue
    const parts = [body]
    for (let j = i + 1; j < lines.length; j += 1) {
      const next = lines[j]
      if (next === '' || MARKER_RE.test(next)) break
      parts.push(next.trim())
    }
    const joined = parts.join('\n')
    message = joined.length > 700 ? `${joined.slice(0, 699)}…` : joined
  }

  return { status, tools, message }
}

/**
 * True when a raw output chunk contains agent-transcript activity: a
 * spinner/status line or a ⏺ entry. The tracker's self-healing uses this to
 * decide that output arriving during 'replied'/'idle' is the agent working,
 * not typed-echo or shell noise.
 */
export function detectAgentActivity(chunk: string): boolean {
  // Claude's agents list is not the agent at work: its `⏺ main` row has an
  // entry's shape, and redrawn over a typed draft it opened a turn per key.
  const lines = withoutAgentsList(stripTermNoise(chunk).replace(CSI_RE, '').split('\n').map((l) => l.replace(/\s+$/g, '')))
  return lines.some((line) => {
    const spinner = SPINNER_LINE_RE.exec(line)
    if (spinner && STATUS_HINT_RE.test(spinner[1])) return true
    const entry = ENTRY_RE.exec(line)
    return entry !== null && entry[1].trim().length > 0
  })
}

/**
 * Completed-turn status body: "Brewed for 4m 15s" — past-tense verb plus
 * elapsed time. Checked before the live hints because completed lines can
 * also carry counters ("Baked for 1m 6s · ↓ 2.1k tokens"). Letters, not
 * `\w`: Claude Code also picks accented verbs ("Sautéed for 18s").
 */
const COMPLETED_STATUS_RE = /^\p{L}+ed for\s+\d/iu
/**
 * In-flight markers on a spinner body: streaming ellipsis, parenthesised
 * progress, token counters, or the (older-TUI) interrupt hint. Progress, not
 * any parenthesis or the word "tokens": a line starts like a spinner far more
 * often than it is one. A question tool's record ("· Which parts? (Alpha /
 * Beta)") stays on the screen, and read as a turn still running it kept the
 * wait for the next question from ever being raised.
 */
const LIVE_HINT_RE = /…|esc to interrupt|[↓↑]\s*[\d.]+k?\s*tokens|\(\s*\d+(?:m\s?\d*s?|s)\b/i

/**
 * True when a spinner status body reads as an in-flight turn, e.g.
 * "Honking… (23m 20s · ↓ 24.5k tokens)" — as opposed to a completed one
 * like "Brewed for 4m 15s".
 */
export function isLiveStatus(status: string): boolean {
  return !COMPLETED_STATUS_RE.test(status) && LIVE_HINT_RE.test(status)
}

/**
 * Agent TUIs paint a live spinner line only while a turn is actively
 * running, so it identifies a live turn even when the tracker never saw the
 * prompt (e.g. a tmux reattach mid-turn) — unlike finished-turn status lines
 * or transcript redraws.
 */
/**
 * Live-tail boundary (unified-scroll item 1): the number of buffer lines,
 * counted FROM THE BOTTOM, that make up the latest task tail — the last
 * COMPLETED status line ("Worked for 12s" family; live spinners excluded)
 * through the input box below it. Null when no completion line exists (the
 * renderer then shows everything). Bottom-relative so main's headless screen
 * and the renderer xterm need no coordinate translation.
 */
export function latestTailLines(text: string): number | null {
  const lines = text.split('\n')
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = stripTermNoise(lines[i])
    const spinner = SPINNER_LINE_RE.exec(line)
    if (!spinner) continue
    if (STATUS_HINT_RE.test(spinner[1]) && !isLiveStatus(spinner[1])) {
      return lines.length - i
    }
  }
  return null
}

/**
 * The LAST status line on a screen, read bottom-up (so a live spinner painted
 * after an old finished line wins), and whether it reads as a finished turn
 * ("✻ Baked for 16s"). Null when the screen has no status line.
 */
export function lastStatusLine(screen: string): { text: string; finished: boolean } | null {
  const lines = stripTermNoise(screen).replace(CSI_RE, '').split('\n')
  for (let i = lines.length - 1, seen = 0; i >= 0 && seen < 30; i -= 1, seen += 1) {
    const spinner = SPINNER_LINE_RE.exec(lines[i])
    if (spinner) return { text: lines[i].trim(), finished: COMPLETED_STATUS_RE.test(spinner[1].trim()) }
  }
  return null
}

/** True when the last status line on the screen reads as a finished turn. */
export function detectTurnEnded(screen: string): boolean {
  return lastStatusLine(screen)?.finished === true
}

/** A full-width horizontal rule: the composer's frame in Claude Code and Codex. */
const RULE_LINE_RE = /^\s*[─━]{10,}\s*$/
/** A submitted prompt's echo starts at column 0; an indented one is reply text. */
const ECHO_AT_START_RE = /^[>❯]\s+(\S.*)$/

/** Claude's own mark for its input box: a no-break space after the prompt, where a sent prompt's echo has a plain one. */
const COMPOSER_MARK_RE = /^\s*[>❯]\u00a0/

/**
 * The newest SENT prompt a screen shows (extractPromptEcho). The input box
 * draws its words like an echo, but they are a draft or the TUI's own hint
 * ("Press up to edit queued messages"): the box, from the rule above it to the
 * rule below, is left out. A draft read here stood in the chat as a prompt
 * nobody sent (owner, 2026-12-23: an agent at work, picked up again after a
 * restart while its next prompt was being written).
 */
export function sentPromptOnScreen(screen: string): string | null {
  const lines = stripTermNoise(screen).split('\n')
  const opensBox = (i: number): boolean =>
    COMPOSER_MARK_RE.test(lines[i]) || (/^\s*[>❯](?:\s|$)/.test(lines[i]) && i > 0 && RULE_LINE_RE.test(lines[i - 1]))
  const kept: string[] = []
  let inBox = false
  for (let i = 0; i < lines.length; i += 1) {
    if (RULE_LINE_RE.test(lines[i])) inBox = false
    else if (opensBox(i)) inBox = true
    if (!inBox) kept.push(lines[i])
  }
  return extractPromptEcho(cleanTurnLines(kept.join('\n')))
}

/**
 * Is the agent showing its own UI for a slash command right now — the
 * `/model` picker, or the screen it leaves behind once closed? True when the
 * newest prompt echo on screen is a UI-only command and no agent entry
 * ("⏺ …") or live spinner came after it.
 *
 * The multiplexer's screen guess reads that picker as work, then as a
 * question (a numbered menu); neither is a turn. Entries only count above the
 * last rule: below it sit the picker's own rows ("● High effort").
 */
export function uiCommandOpen(screen: string): boolean {
  // A live spinner anywhere is a turn running, whatever sits in the box.
  if (detectLiveWork(screen)) return false
  const lines = stripTermNoise(screen).replace(CSI_RE, '').split('\n')
  let aboveRule = false
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i]
    if (RULE_LINE_RE.test(line)) {
      aboveRule = true
      continue
    }
    const entry = ENTRY_RE.exec(line)
    if (aboveRule && entry !== null && entry[1].trim().length > 0) return false
    const echo = ECHO_AT_START_RE.exec(line)
    if (!echo || MENU_ROW_RE.test(echo[1])) continue
    // The input box (a rule right above it) holds a draft, not a submit.
    if (i > 0 && RULE_LINE_RE.test(lines[i - 1])) continue
    return aboveRule && isUiCommand(echo[1])
  }
  return false
}

/** The input box's own row, Claude's or Codex's. */
const BOX_ROW_RE = /^\s*[>❯›](?:\s|$)/
/** A status row stands at the pane's edge; words quoted in a reply are indented under their entry. */
const EDGE_STATUS_RE = /^[✻✽✳✢✶✦✺✹✸✷·∗*+]\s+(\S.*)$/
/** Codex's: "• Working (12s • esc to interrupt)". */
const CODEX_LIVE_ROW_RE = /^•\s.*esc to interrupt\)\s*$/i
/** "… · esc to interrupt · …": a part of the footer under the box, there only while a turn runs (Claude 2.1.35x, Codex 0.179). */
const FOOTER_LIVE_RE = /(?:^|·)\s*esc to interrupt\s*(?:·|\s{2}|$)/i
const STATUS_REACH = 15

/**
 * Does the screen, as it stands, show a turn running? Only the rows a TUI says
 * so in: the status row nearest above the input box, and the footer under it.
 * detectLiveWork below also reads chunks of output, so it takes the words
 * anywhere, and a resting agent whose reply quotes "esc to interrupt" reads as
 * working there.
 */
export function liveStatusOn(screen: string): boolean {
  const rows = stripTermNoise(screen).replace(CSI_RE, '').split('\n').map((row) => row.trimEnd()).filter((row) => row !== '')
  const box = rows.findLastIndex((row) => BOX_ROW_RE.test(row))
  if (box >= 0) {
    // Past the box's lower rule, where there is one: a draft's own rows stand above it.
    const rule = rows.findLastIndex((row) => RULE_LINE_RE.test(row))
    if (rows.slice(Math.max(box, rule) + 1).some((row) => FOOTER_LIVE_RE.test(row))) return true
  }
  for (const row of rows.slice(0, box < 0 ? undefined : box).slice(-STATUS_REACH).reverse()) {
    if (CODEX_LIVE_ROW_RE.test(row)) return true
    const status = EDGE_STATUS_RE.exec(row)?.[1]
    if (status !== undefined && STATUS_HINT_RE.test(status)) return isLiveStatus(status)
  }
  return false
}

export function detectLiveWork(chunk: string): boolean {
  const plain = stripTermNoise(chunk).replace(CSI_RE, '')
  if (/esc to interrupt/i.test(plain)) return true
  return plain.split('\n').some((line) => {
    const spinner = SPINNER_LINE_RE.exec(line)
    return spinner !== null && isLiveStatus(spinner[1])
  })
}
