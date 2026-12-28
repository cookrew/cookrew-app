import { EventEmitter } from 'node:events'
import type { OwnerInputVerdict, PtySession } from './pty'
import { sessionNameFor } from './pty'
import { diffOutput } from './ask'
// The dispatch engine's own prompt-identity rule, reused verbatim: ONE
// normalization decides both "did the prompt land?" and "is this turn the
// dispatched one?" — two rules would let a prompt land under one and never
// complete under the other.
import { contextExhausted, promptAnswersDispatch, type FinalTurnAnswer } from './dispatch'
// The delta seam's wire type is the parser lane's (shared/session-turns) —
// one definition, or the emitter and this applier drift apart.
import type { HistoryDelta } from '../shared/session-turns'
export type { HistoryDelta }
import { agentStatus } from './herdr-agent-status'
import { HARNESS_CARDS, harnessOfCommand } from '../shared/harness-catalog'
import { isHarnessNotice } from '../shared/harness-notice'
// The one-producer lease (Sol r6 P0-1): the PTY guard consults it so owner
// bytes are refused while a dispatch DELIVERY is mid-submission — the shared
// input box may hold its half-ingested paste.
import {
  CONTAMINATED_REFUSAL,
  DISPATCH_RESIDUE_REFUSAL,
  defaultProducerLease,
  type ProducerLease
} from './producer-lease'
import { summarizeTurn, TurnSummarizer } from './sous'
import type { SousReadiness } from './sous-breaker'
import type { TurnStore } from './turn-store'
import { ScrapeHistoryStore } from './scrape-history'
import { migrationIdentityOf } from './mark-migration'
import type { MarkPatch } from './marks'
import {
  RECOVERED_PROMPT_LABEL,
  TerminalActivity,
  TurnPhase,
  TurnRecord,
  appendTurnRecord,
  cleanTurnLines,
  dedupePhantomEchoes,
  detectAgentActivity,
  isCommandPrompt,
  isUiCommand,
  detectAttention,
  detectLiveWork,
  uiCommandOpen,
  detectTurnEnded,
  lastStatusLine,
  feedPromptBuffer,
  sentPromptOnScreen,
  type LineFeedKey,
  type PromptFeed,
  isLiveStatus,
  latestTailLines,
  parseAgentGlance,
  scrollLineOf,
  tailLines
} from '../shared/turn'
import { sentWordsInBox, type SentWords } from './unsent-words'
import { menuAsksOnScreen, menuHeldOnScreen, menuUpOnScreen, waitChoiceOfScreen, type WaitChoice } from '../shared/wait-choice'
import { aboutOfScreen, wholeBrief, type WaitAbout } from '../shared/wait-about'

/** Output silence that counts as "the agent finished its turn". */
const QUIESCENCE_MS = 2500
/**
 * The silence that is enough when herdr has ALREADY watched the turn end
 * ('done') and the screen's last status line is a finished one: two witnesses
 * that agree, so only a repaint's worth of settle is left to wait out.
 */
const DONE_SETTLE_MS = 600
/**
 * How long a turn the screen shows as finished waits for the agent's file to close it before
 * its last lines may be read as a question. The file is read every 2 s; the reply in it says
 * what is only a reply ("4. Yes, done" rang the person 0.4 s before its turn closed, 2026-12-25).
 */
const FILE_CLOSE_MS = 8000
/**
 * How long a herdr 'working' report holds a turn open with NO output at all.
 * Long enough for slow silent tool calls, short enough that a detector stuck
 * at 'working' cannot pin a turn open for the rest of the run.
 */
const WORKING_TRUST_MS = 60_000
/**
 * How long a hosted agent's turn (harness-catalog · hosted) holds with no
 * output, when its transcript has not closed it and its host says `working`.
 * Not a stuck screen guess, so far past WORKING_TRUST_MS: Alma polled a build
 * once a minute with nothing drawn in between (owner, 2026-11-29). The bound
 * is for a host that died without a word.
 */
const HOSTED_TRUST_MS = 30 * 60_000
/**
 * How long after the card's Enter the host may write that turn's `user`
 * record: it first catches up with the Alma thread (cli/cookrew-acp.mjs
 * runTurn · beforeTurn). A record later than this is another turn.
 */
const HOSTED_START_SLACK_MS = 30_000
/**
 * An Enter that started no turn counts as "pending input" for this long —
 * agent output arriving within the window re-enters 'thinking' (self-heal).
 */
const RESUME_WINDOW_MS = 30_000
/** Min gap between rendered-screen scans in the self-heal path. */
const HEAL_SCAN_MS = 1000
/**
 * A held lone ESC may be the first half of a split Shift+Enter (ESC CR) or a
 * paste marker, and those halves arrive back to back. Held longer than this
 * over an EMPTY box, it was an Esc keypress of its own (closing a picker): the
 * next chunk is fed without it, so a later Enter submits instead of reading as
 * Shift+Enter. Over typed text it keeps pairing — the TUI may still read the
 * two bytes together, and a missed newline there would clear the mark beside
 * live owner text.
 */
const LONE_ESC_PAIR_MS = 100
/** A new line typed into the box: Shift+Enter (ESC CR), or the LF an agent reads as Ctrl+J. */
const SOFT_NEWLINE_RE = /\x1b\r|\n/
/**
 * After a menu answer, herdr's "blocked" lags the menu closing by a few
 * hundred ms, and the answer's spinner is not up yet: inside this window
 * blocked is believed only while the screen still shows a question.
 */
const ANSWER_GRACE_MS = 1500
/**
 * How long a menu must stay off the screen to count as gone. A TUI going from
 * one menu to the next (Submit to Review) redraws through frames with neither.
 */
export const MENU_GONE_SETTLE_MS = 300
/** Reads of a pane's history one wait may make, and their pace: a box's countdown repaints every second. */
const BOX_READS = 4
const BOX_READ_GAP_MS = 1000
/** How soon a box already whole is read again once its pane has printed: the next box can end like this one. */
const BOX_RECHECK_MS = 5000
/**
 * Paced Sous title-backfill: one record per tick so a burst never trips the
 * summarizer's breaker (which would null out a whole sequential pass).
 */
const BACKFILL_TICK_MS = 2000
/**
 * Cooldown before retrying the SAME record, doubled on every failure up to
 * the cap — the record that just timed out is never the next tick's pick,
 * and one unfittable record cannot starve the rest.
 */
const BACKFILL_RETRY_MS = 60_000
const BACKFILL_RETRY_CAP_MS = 1_800_000
/** A title refresh that found both summarizer slots taken tries again soon, not in 15 s. */
const TITLE_BUSY_RETRY_MS = 1500
/** Minimum turn duration before quiescence may end it (agent spin-up). */
const GRACE_MS = 1500
const POLL_MS = 400
const PUSH_THROTTLE_MS = 250
const SUMMARY_TAIL = 14
const REPLY_TAIL = 60
/**
 * Rows behind a mirrorless pane's clean tail kept for the glance: the parser
 * scans the last 15 lines itself, and the spinner sits above the composer,
 * so a little more than that keeps the status line inside the window.
 */
const GLANCE_TAIL = 40
/**
 * First Sous title request fires almost immediately — the prompt alone is
 * enough for a first title, and many real turns finish within seconds.
 */
const TITLE_FIRST_MS = 800
/** While the turn keeps running, refresh the Sous title at this cadence. */
const TITLE_REFRESH_MS = 15_000

/** Tolerance between tracker turn start and the session prompt entry time. */
const IN_FLIGHT_STAMP_SLACK_MS = 5000

/**
 * Clock slack applied to the armedAt eligibility bound when scanning durable
 * records for a dispatch's answer: the file's timestamps come from the
 * harness's clock at prompt-entry time, armedAt from ours at stamping time,
 * and a record a breath older than the arming can still be the dispatched
 * turn. Prompt identity — full, not a prefix — is the proof; this only sets
 * how far back the scan is allowed to look.
 */
const DISPATCH_ARM_SLACK_MS = IN_FLIGHT_STAMP_SLACK_MS

/**
 * Did this turn take the dispatched brief in while it ran (2026-12-20)? A
 * brief typed into an agent that is mid-turn opens no turn: Claude Code hands
 * it over at the next tool boundary, and no record ever carries it as a
 * prompt. The dispatch then matched nothing, stayed running until the
 * ten-minute sweep, and held every later one behind it. The same exact-bytes
 * identity as a prompt, on words handed over no earlier than `since`.
 */
function absorbedAnswers(record: TurnRecord, prompt: string, since: number): boolean {
  return record.absorbed?.some((taken) => taken.at >= since && promptAnswersDispatch(taken.words, prompt)) === true
}

/** How long an open turn's file may stay quiet and still count as moving: Claude writes nothing during a foreground command, and allows one ten minutes. */
const OWN_TURN_QUIET_MS = 15 * 60_000
/** How long a running subagent or monitor can stand in for the turn's own lines: a monitor may have no end, and the ask holds the agent's queue. */
const OWN_TURN_WAITS_MS = 2 * 60 * 60_000

/** The record answers the dispatch armed at `cutoff`: it opened with its brief since then, or took it in mid-turn. */
function answersDispatch(record: TurnRecord, prompt: string, cutoff: number): boolean {
  return (record.startedAt >= cutoff && promptAnswersDispatch(record.prompt, prompt)) || absorbedAnswers(record, prompt, cutoff)
}

/**
 * How long a confirmed-delivery prompt fact waits for its turn to open before
 * it goes stale. Matches the self-heal resume window: past it, output can no
 * longer be assumed to belong to the delivered prompt.
 */
const DELIVERED_PROMPT_WINDOW_MS = RESUME_WINDOW_MS

/**
 * How long a scrape-emitted latency observation stays matchable against its
 * file closure before it expires (Sol r3 P1-12). Bounded so the per-terminal
 * identity set cannot grow for the life of the process; generous enough that
 * a reconcile lagging the screen by minutes still matches.
 */
const SCRAPE_EMIT_TTL_MS = 10 * 60_000

/** Normalized-prefix prompt equality for carrying titles across reconciles. */
const PROMPT_MATCH_CHARS = 48

function promptsMatch(scraped: string, exact: string): boolean {
  if (scraped.length === 0 || scraped === RECOVERED_PROMPT_LABEL) return true
  const key = (s: string): string =>
    s.trim().replace(/\s+/g, ' ').toLowerCase().slice(0, PROMPT_MATCH_CHARS)
  return key(scraped) === key(exact)
}

/**
 * Does a scrape-emitted latency observation's prompt identify a durable
 * record as ITS exchange? Stricter than promptsMatch: an observation with no
 * usable prompt (null, empty, the recovered label, a collapsed paste
 * placeholder) identifies NOTHING — matching it loosely is exactly how a
 * nearby owner turn stole a dispatch's sample (Sol r4 P1). And the bytes
 * must be EXACT (Sol r5 P1): the old 48-char normalized-prefix fallback let
 * two different prompts sharing a prefix pair up and silently suppress a
 * real sample. A rendering the TUI rewrapped or truncated simply cannot
 * identify its record here — the observation stays queued until its TTL and
 * the exchange reports twice, which is honest; a wrong suppression is not.
 */
function observationAnswers(observed: string | null, recordPrompt: string): boolean {
  if (observed === null || observed.length === 0 || observed === RECOVERED_PROMPT_LABEL) {
    return false
  }
  if (observed.startsWith('[Pasted text')) return false
  return observed === recordPrompt
}

/**
 * Could this settled scrape turn's recovered prompt NOT prove its own
 * identity (Sol r4 P1 replay guard)? True for the shapes a TUI leaves when
 * the real bytes never crossed the input stream: no prompt at all, the
 * recovered-turn label, a collapsed paste placeholder, or a truncated prefix
 * of the attempted bytes. A full, different prompt is PROVABLE — that turn
 * belongs to someone else and must never be replayed onto the dispatch.
 */
/**
 * Is a delta-carried record the SAME exchange as the row it would replace?
 * Same slot (index) and, when both sides carry a uuid, the same uuid — the
 * guard that keeps a rewind-reused index from inheriting a stranger's
 * title/read-marker through the incremental path.
 */
function sameExchange(incoming: TurnRecord, current: TurnRecord): boolean {
  if (incoming.index !== current.index) return false
  if (incoming.uuid !== undefined && current.uuid !== undefined) {
    return incoming.uuid === current.uuid
  }
  return true
}

/** Carry what the reconcile source cannot know onto the superseding record. */
function carryOverOnto(incoming: TurnRecord, replaced: TurnRecord): TurnRecord {
  return {
    ...incoming,
    ...(replaced.title !== undefined ? { title: replaced.title } : {}),
    ...(replaced.seenAt !== undefined ? { seenAt: replaced.seenAt } : {}),
    ...(replaced.scrollLine !== undefined ? { scrollLine: replaced.scrollLine } : {})
  }
}

/**
 * WHERE an incoming reconcile sits in the ledger — the position of the record
 * whose uuid the incoming run starts at, or -1 when the ledger has never seen
 * it.
 *
 * This is the one fact both halves of the reconcile need and neither may guess.
 * The NUMBERING needs it to shift the run onto its true indices; the MERGE
 * needs it to know which prefix of the ledger the run does not speak for.
 * mergeOntoLedger resolves it ONCE and hands both halves the same answer — two
 * scans of the same ledger would be a second chance to disagree about the seam,
 * as well as a second walk of it per turn.
 *
 * -1 means NO EVIDENCE, and it is returned rather than approximated: an
 * incoming head the ledger does not contain is a genuinely new conversation (or
 * a transcript this ledger has no relationship to), and inventing an offset for
 * it would splice a stranger's history onto this agent's rail — silently, since
 * the numbering would look perfect. Refusing to align costs a numbering restart
 * the UI shows honestly.
 */
export function ledgerAnchor(
  existing: readonly TurnRecord[],
  incoming: readonly TurnRecord[]
): number {
  const head = incoming[0]
  if (!head?.uuid || existing.length === 0) return -1
  return existing.findIndex((r) => r.uuid === head.uuid)
}

/**
 * Number an incoming reconcile against the LEDGER, not against the file it was
 * parsed from.
 *
 * parseSessionTurns numbers a transcript's turns from 1, because that is all
 * one file can know. The ledger is the durable record and may hold a history
 * that spans several transcripts — after a compact, or after a lineage
 * recovery. The parse then says "this is turn 1" about a turn the record calls
 * 598, and the next reconcile OVERWRITES recovered history with live turns.
 * That is the original bug one layer up: the durable record is the truth and
 * the parse is a cache of it that can silently disagree.
 *
 * So the base is DERIVED: find where the incoming run starts in the existing
 * history by message uuid, and continue from there. It closes the class rather
 * than the instance — an external edit, a restore from a backup, or two writers
 * all reconcile back to what the record says instead of what a parse assumed.
 *
 * Returns the records unchanged when there is nothing to align to: no uuids, or
 * an incoming head the ledger has never seen (a genuinely new conversation).
 * Alignment is never invented — a wrong offset would be the same silent
 * overwrite in the other direction.
 *
 * NUMBERING ONLY. This returns the incoming run and nothing else, which is
 * correct for what it is and was NOT sufficient as a fix: see mergeOntoLedger
 * for why a correctly-numbered fragment, saved as the whole truth, still
 * destroys everything in front of it.
 */
export function alignToLedger(
  existing: readonly TurnRecord[],
  incoming: readonly TurnRecord[]
): TurnRecord[] {
  return mergeOntoLedger(existing, incoming).aligned
}

/** An incoming run placed against the ledger: what it replaces, what it does not. */
export interface LedgerMerge {
  /** Ledger records ahead of the run, kept verbatim — indices untouched. */
  kept: readonly TurnRecord[]
  /** The run, renumbered onto the positions the ledger says it occupies. */
  aligned: TurnRecord[]
}

/**
 * Place an incoming reconcile against the ledger: MERGE, never replace.
 *
 * CRITICAL-1, ROUND 2. Numbering the run correctly was not the fix. A reconcile
 * parses ONE transcript, and a ledger may span several — so the run is evidence
 * about its own turns and about nothing before them. replaceHistory then hands
 * its result to a full save, and a full save means THESE RECORDS ARE THE WHOLE
 * TRUTH: everything not in the run is erased from the conversation file and the
 * annotation sidecar together. Measured against a real store, a restored 613
 * became 16 on the next reconcile — with the indices 598..613 perfectly right,
 * which is what made it look fixed.
 *
 * So the seam is drawn at the anchor. At or after it, the run is the authority
 * and replaces what was there — that is how a /rewind still shrinks, and it
 * must keep working: the run genuinely says those turns are gone. Before it,
 * the run has no evidence at all, so the ledger is kept verbatim.
 *
 * Anchor 0 and anchor -1 both yield an empty `kept` and degenerate to a plain
 * replace, for opposite reasons: at 0 there is nothing in front of the run, and
 * at -1 there is nothing PROVEN in front of it. The second is why this merges
 * with a ledger rather than concatenating onto one — an unanchorable run must
 * not be appended to a history it may have no relationship to.
 *
 * `continues` is the ONE exception to the no-anchor rule, and it is a fact the
 * caller must have proven, not a hint. See TurnTracker.declareRotation.
 *
 * THE ONE CASE THIS CANNOT SEPARATE, named because it decided the rule: a run
 * whose head sits partway into the ledger is either a transcript that starts
 * there (a compact, a recovery — keep the prefix) or a rewind that removed the
 * turns in front of it (drop them). Nothing local tells them apart: both number
 * from 1, both leave the ledger holding records the run does not mention. So it
 * is decided by which way it is safe to be wrong. Keeping records a rewind
 * removed leaves stale rows at the head of a rail — visible, and repairable by
 * a rebuild. Dropping records a compact put there destroys history no
 * transcript can give back. A real /rewind is unaffected either way: it
 * truncates the END of a transcript, so the run's head does not move and the
 * drop lands after the anchor, where the run rules.
 */
export function mergeOntoLedger(
  existing: readonly TurnRecord[],
  incoming: readonly TurnRecord[],
  options: { continues?: boolean } = {}
): LedgerMerge {
  const at = ledgerAnchor(existing, incoming)
  if (at < 0) {
    // No shared turn — but a PROVEN rotation says this run continues the
    // ledger anyway, and a compact is exactly that: a fresh transcript whose
    // turns the ledger has never seen, continuing the same conversation. The
    // caller carries the burden of proof (see TurnTracker.declareRotation);
    // without it this stays a replace, because an unplaceable run is normally
    // no evidence of anything.
    if (!options.continues || existing.length === 0) return { kept: [], aligned: [...incoming] }
    return { kept: existing, aligned: shiftTo(incoming, existing[existing.length - 1].index + 1) }
  }
  return {
    kept: at > 0 ? existing.slice(0, at) : [],
    aligned: shiftTo(incoming, existing[at].index)
  }
}

/** Renumber a run so its head lands on `base`, keeping its internal spacing. */
function shiftTo(incoming: readonly TurnRecord[], base: number): TurnRecord[] {
  const shift = base - incoming[0].index
  // Only rebuild the records when the numbering actually disagrees, so the
  // ordinary case (a single-transcript agent) is untouched and cheap.
  if (shift === 0) return [...incoming]
  return incoming.map((record) => ({ ...record, index: record.index + shift }))
}

/**
 * Position of the LAST record carrying `index` — scanned from the tail
 * because the record a fresh title targets is almost always the newest one,
 * so the common case costs O(1), not O(history). -1 when absent.
 */
function lastPositionOfIndex(records: readonly TurnRecord[], index: number): number {
  for (let at = records.length - 1; at >= 0; at -= 1) {
    if (records[at].index === index) return at
  }
  return -1
}

function promptUnprovable(recovered: string | null, attempted: string): boolean {
  if (recovered === null || recovered.length === 0) return true
  if (recovered === RECOVERED_PROMPT_LABEL) return true
  if (recovered.startsWith('[Pasted text')) return true
  return recovered.length < attempted.length && attempted.startsWith(recovered)
}

/**
 * Find the prior record that is the SAME exchange as `record`, for carrying
 * over the Sous title / read marker on reconcile:
 * - exact message-uuid match wins (survives an index shift from a rewind);
 * - otherwise fall back to same index + matching prompt, which MIGRATES a
 *   legacy titled record (persisted before uuid-stamping, so it has no uuid)
 *   onto its now-uuid-bearing successor — but NOT across a genuine rewind,
 *   where the prior at that index carries a different uuid.
 */
function matchPrior(
  record: TurnRecord,
  byUuid: Map<string | undefined, TurnRecord>,
  byIndex: Map<number, TurnRecord>
): TurnRecord | undefined {
  if (record.uuid && byUuid.has(record.uuid)) return byUuid.get(record.uuid)
  const at = byIndex.get(record.index)
  if (!at) return undefined
  if (record.uuid && at.uuid && at.uuid !== record.uuid) return undefined
  return promptsMatch(at.prompt, record.prompt) ? at : undefined
}

/**
 * One scrape-emitted latency observation awaiting its file closure.
 * `startedAt` is the observed turn's start — an eligibility floor, never an
 * identity; `observedAt` is when the observation was RECORDED
 * (noteScrapeEmitted ran) and is the TTL clock (Sol r5 P1: keying retention
 * on the turn's start expired any turn longer than the TTL the instant it
 * settled, so a two-hour turn's sample was "stale" on arrival and its file
 * closure billed a second public sample); `prompt` is the observed
 * prompt-of-record; `uuid` is stamped by reconcile once the durable record
 * for this exchange is known.
 */
interface ScrapeObservation {
  startedAt: number
  observedAt: number
  prompt: string | null
  uuid?: string
}

/** The half of a TerminalActivity that costs a full-buffer walk to produce. */
interface DerivedActivity {
  lines: string[]
  waitChoice: WaitChoice | null
  glance: TerminalActivity['glance']
  tailLines: TerminalActivity['tailLines']
}

/** An agent's box takes a typed LF for a new line; a shell runs its line on one. */
const lineFeedOf = (t: { agent: boolean }): LineFeedKey => (t.agent ? 'newline' : 'enter')

interface TrackedTerminal {
  session: PtySession
  /**
   * Bumped on every output chunk and whenever `snapshot` is re-anchored — the
   * ONLY things the expensive, output-derived half of activityOf depends on.
   * Read by the activity cache below; see `activityCache`.
   */
  outputRev: number
  /**
   * Last output-derived activity fields, with the key they were derived at.
   * activityOf recomputes them only when that key changes.
   *
   * Deliberately narrow. It caches ONLY what costs something — the fields that
   * walk the whole xterm buffer — and never the cheap scalars (phase, prompt,
   * reply, title, pending input, counts), which are recomputed every call. A
   * missed invalidation can therefore never show a stale prompt or phase; the
   * worst it can do is reuse a tail for output that has not arrived, and the
   * rev is bumped at the one place output arrives.
   */
  activityCache: { key: string; derived: DerivedActivity } | null
  agent: boolean
  phase: TurnPhase
  /** Since when the screen shows this turn finished while its file has not closed it. */
  endSeenAt?: number
  /** The buffer is words the owner sent that never left the box (takeBackSent), nothing typed since. */
  unsent?: boolean
  promptBuffer: string
  /** Open bracketed paste spanning input chunks (feedPromptBuffer state). */
  inPaste: boolean
  /** Partial paste marker withheld between input chunks (feedPromptBuffer). */
  heldInput: string
  /** Epoch ms heldInput was last set; ages out a lone ESC (LONE_ESC_PAIR_MS). */
  heldAt: number
  /** Epoch ms of the last menu answer (ANSWER_GRACE_MS); 0 when none. */
  answeredAt: number
  /** A wait's screen held a menu up, and its going has not been settled. */
  menuShown: boolean
  /** The rows last read, drawn while a missing menu settles. */
  lastChoice: WaitChoice | null
  /** A box taller than the screen, as the pane's history has it, for this wait. */
  boxRead: WaitAbout | null
  /** That read: in hand, how many this wait, when the last began. */
  boxReading: boolean
  boxReads: number
  boxReadAt: number
  /** Moves on when what was read no longer counts: a read begun before it is dropped. */
  boxGen: number
  /** outputRev as the last read landed: anything past it was printed since. */
  boxReadRev: number
  /** The next try at a box nothing else will wake: a quiet one prints nothing more. */
  boxRetry: ReturnType<typeof setTimeout> | null
  /** Running while a menu is missing from the screen: see menuMissing. */
  menuLeaving: ReturnType<typeof setTimeout> | null
  /** Waits entered so far (TerminalActivity.waitSeq). */
  waitSeq: number
  /** Epoch ms of the last Enter that did NOT start or answer a turn; 0 when consumed. */
  lastSubmitAt: number
  /**
   * Sticky per-turn flag: has the CURRENT turn seen any user input since it
   * opened? Set on typing/submit; reset only when a turn opens from NON-input
   * (a boot-noise self-heal). Unlike lastSubmitAt (which resumeThinking
   * resets to 0), this survives a resume, so a first ask that merges into a
   * boot phantom is never mistaken for input-less boot noise at finalize.
   */
  sawInputThisTurn: boolean
  /**
   * The read record this turn self-healed over, with nobody's input behind
   * it: a repaint that showed a spinner, or the agent waking by itself. Null
   * on any turn someone asked for. See healedOverRead.
   */
  healedOver: number | null
  /**
   * The screen's last status line when this turn opened (lastStatusLine): the
   * PREVIOUS turn's finished line, which must not end this one.
   */
  startStatus: string | null
  /** Epoch ms of the last self-heal viewport scan (throttle). */
  lastHealScanAt: number
  /**
   * The model's view of the REAL input box may understate it (Sol r9 P0-2):
   * true after a clear op (Ctrl-U/Ctrl-C) landed on a multiline-or-unknown
   * buffer — the op provably clears at most ONE line, so the box may retain
   * text the model no longer shows — and from the moment of tracking when
   * the owner-editing mark predates this attachment (a detach carried
   * unwatched bytes). While true, NO modelled-empty state is proof of a
   * clean box and the editing mark survives every control byte; only a
   * positively observed submit (the box consumed wholesale) re-anchors the
   * model to a provably known state.
   */
  unprovenBox: boolean
  prompt: string | null
  snapshot: string
  /** Scrollback line where the current turn began (checkpoint mapping). Null until known (anchorTurn). */
  turnStartLine: number | null
  /** Counts the start lines asked beside the main thread: only the newest ask's answer is kept. */
  anchorAsk: number
  reply: string | null
  replyStartedAt: number
  /** Latest Sous (local model) summary of the current turn. */
  title: string | null
  /** Bumped on every turn start so stale summaries are dropped. */
  titleGen: number
  /**
   * The titleGen whose summarizer throw has been logged, so a deterministic
   * fault is one line per turn, not one unhandled rejection every 15 s.
   */
  titleThrewGen: number | null
  /** The turn and input of the last refresh Sous answered: the same again is not asked. */
  titleAsked: string | null
  turnStartedAt: number
  pushTimer: NodeJS.Timeout | null
  pollTimer: NodeJS.Timeout | null
  titleTimer: NodeJS.Timeout | null
  onInput: (data: string, source?: 'dispatch') => void
  onData: (data: string) => void
  onParsed: () => void
  onReplay: () => void
  onExit: () => void
}

/**
 * A dispatch waiting for this terminal's next completed turn (v4 §3). The
 * stamp is set by the dispatch service just before the prompt goes out and
 * consumed by the first turn to finish, so the correlation cannot leak onto a
 * later turn the caller never asked for.
 */
interface PendingDispatch {
  id: string
  /**
   * What the dispatch actually asked. Completion demands prompt IDENTITY, not
   * just a start time after the arming — a human ask racing the dispatch into
   * the same agent also starts a turn after armedAt, and a stamp consumed by
   * timestamp alone would bill the caller for that stranger's exchange.
   * Compared as EXACT bytes (promptAnswersDispatch): with every producer
   * serialized, exact-bytes + armedAt is the exchange identity.
   */
  prompt: string
  /** Prevents a dispatch from claiming a turn already in flight when it armed. */
  armedAt: number
  /**
   * onOwnerPreempt has fired for this dispatch — exactly once. In production
   * the wired interrupt disarms the stamp synchronously, so this guard only
   * matters when the callback is absent or chose not to act.
   */
  preemptFired?: boolean
}

/**
 * The arming GENERATION a delivery confirmation belongs to (Sol r5 P1). The
 * dispatch service mints one when it stamps the tracker (noteDispatch) and
 * passes it to every attempted/confirmed/retract call for that delivery, so a
 * confirmation returning AFTER the dispatch settled — stamp consumed,
 * cleared, or re-armed for a retry — is a NO-OP instead of minting a fresh
 * deliveredPrompt/open-turn fact that no turn will ever resolve.
 */
/**
 * Where a terminal's durable history comes from (setHistorySource): its session
 * file, the screen scrape, or the scrape covering a watched file that has not
 * appeared yet — live only, never saved.
 */
export type HistorySource = 'file' | 'scrape' | 'awaiting'

/**
 * How long an awaited session file may take before the scrape is saved again. A
 * fresh Claude boot writes its file once the UserPromptSubmit hooks finish
 * (seconds; 40 s measured on 12-10); minutes means the file is not coming.
 */
export const AWAIT_FILE_GRACE_MS = 3 * 60_000

export interface DispatchDeliveryGen {
  dispatchId: string
  /**
   * Clock stamp of the arming this delivery ran under: a re-armed retry of
   * the SAME dispatch id is a new generation the old delivery's late
   * confirmation must not touch. Compared with IN_FLIGHT_STAMP_SLACK_MS of
   * slack — the caller's stamp and the tracker's are taken moments apart on
   * the same clock.
   */
  armedAt: number
}

/**
 * Payload of the tracker's 'turn' event: one real exchange finished, and how
 * long the agent took over it. Deliberately metadata only — the terminal to
 * attribute it to, the milliseconds, and identifying indices — so nothing
 * about the conversation can ride out to the event log on it.
 */
export interface CompletedTurn {
  terminalId: string
  /** Milliseconds from the turn opening ('thinking') to 'replied'. */
  durationMs: number
  /**
   * The dispatch this turn answers (v4 §3), when the work arrived over the
   * API rather than from a human at the keyboard. Absent otherwise — an
   * agent's own next turn is nobody's dispatch, and correlating it to one
   * would invent an attribution.
   */
  dispatchId?: string
  /**
   * Index of the TurnRecord this completion belongs to, when a durable record
   * identifies it. The listener that closes a dispatch must consume THIS —
   * never `history.at(-1)`: a new user prompt can land in the same reconcile
   * batch as the dispatched turn's finality (tail overtake), and the tail is
   * then somebody else's open exchange.
   */
  turnIndex?: number
  /**
   * STABLE identity of the answering record — its harness message uuid, when
   * the durable record carries one (Sol r4 P1). turnIndex is a display
   * ordinal a rewind/branch switch can reuse; the listener passes THIS to
   * DispatchService.completeTurn so the persisted dispatch stays resolvable
   * after index reuse. Absent for scrape-only records without a uuid.
   */
  turnUuid?: string
  /**
   * True when this exchange's public latency sample already rode an earlier
   * 'turn' event — the scrape observed an attached file-backed turn settle
   * and emitted, and this later event is the file closer enriching the SAME
   * exchange with its dispatch closure. One public completion per exchange:
   * the listener must not record a second latency sample for it.
   */
  latencyReported?: boolean
  /**
   * How the answering record says the turn ENDED (Sol r3 P1-7): the parser's
   * native terminal outcome, present only on file-closer events whose record
   * carries one. Absent = 'done' — the field arrives in a parallel parser
   * lane and every consumer must tolerate its absence. The dispatch listener
   * maps it to the record's terminal state (done → done, failed → failed
   * with reason 'its turn ended on a model error', interrupted → interrupted).
   */
  outcome?: 'done' | 'failed' | 'interrupted'
}

/**
 * A mirrorless pane's live glance: the same parse a mirrored terminal gets
 * from its output delta, run over the captured pane instead. A repaint that
 * lands between parsings leaves the status or the tools empty for a moment;
 * the previous reading is kept until the pane says otherwise, so the chat's
 * thinking line does not blink away and back.
 */
function paneGlance(raw: string, previous: TerminalActivity['glance']): TerminalActivity['glance'] {
  const next = parseAgentGlance(raw)
  const status = next.status ?? previous?.status ?? null
  const tools = next.tools.length > 0 ? next.tools : (previous?.tools ?? [])
  if (status === null && tools.length === 0 && !previous) return null
  return { status, tools, message: next.message ?? previous?.message ?? null }
}

/** Did words end in a line break of their own, before the Enter that ends `typed`? */
const endsInBreak = (typed: string): boolean =>
  /[\r\n]\s*$/.test(typed.replace(/\x1b\[20[01]~/g, '').replace(/\r[^\r]*$/, ''))

/** The wheel, a click, focus coming or going: reports about the view, nothing typed. */
const VIEW_ONLY_RE = /^(?:\x1b\[(?:[IO]|<[\d;]+[Mm]))+$/

/**
 * Watches every PTY and derives per-terminal turn state for the summary
 * cards: Enter starts a turn ('thinking', streaming the new-output tail as a
 * live thinking chain), output quiescence ends it ('replied', exposing the
 * cleaned reply). Shell terminals just stream a viewport tail.
 */
export class TurnTracker extends EventEmitter {
  private tracked = new Map<string, TrackedTerminal>()
  /**
   * Phases known from the MULTIPLEXER for terminals with no local mirror.
   *
   * Terminals stay detached on a cold start, and everything else here is
   * derived from a live PtySession — so a boot canvas of hard-working agents
   * painted itself entirely READY, green coins and all, until someone zoomed
   * a card and attached a PTY. The backend already knew: herdr reports
   * working/blocked per pane, for free, before any mirror exists. This holds
   * that answer for exactly the terminals that cannot answer for themselves;
   * the moment a mirror attaches, the real screen outranks it.
   */
  private backendPhase = new Map<string, { phase: TurnPhase; agent: boolean; at: number; choice?: WaitChoice | null }>()
  /**
   * What a pane with no mirror last showed (observePane).
   *
   * `raw` is the pane's own tail, chrome and spinner line included; `glance`
   * is what that tail says the agent is doing. A mirrored terminal gets both
   * from its output delta, but a terminal nobody mirrors (a restart, a
   * workspace switch, an agent whose card is not on the canvas) has only this
   * read — without the glance the chat feed could say "working" and nothing
   * more, and the thinking line never appeared or moved.
   */
  private paneLines = new Map<string, { lines: string[]; raw: string; glance: TerminalActivity['glance']; agent: boolean; at: number }>()

  /**
   * The local-producer serializer (Sol r3 P0-2c, synchronous-durable per
   * Sol r4 P0-1d): the owner at the keyboard submits a NEW prompt into a
   * terminal carrying an armed dispatch. Wired by the conductor to interrupt
   * that dispatch ('preempted by owner input') AND report whether the
   * interrupt row durably committed — the wiring returns
   * `!dispatchService.hasOpenDispatch(terminalId)`. `false` means the
   * transition parked fail-closed (ledger down, reservation kept): the
   * owner's write is then REFUSED by the PTY guard rather than delivered
   * beside a live reservation. `true`/`undefined` (legacy void wirings) read
   * as committed. Fired BEFORE the owner's turn opens; the dispatch's own
   * pty-fallback delivery is exempt BY SOURCE TAG, never by byte equality
   * (Sol r4 P0-1b) — an owner typing the identical bytes still preempts.
   * With this plus the HTTP producers' 409s, every producer at an armed
   * terminal is serialized — the invariant that lets exact-bytes + armedAt
   * stand as exchange identity.
   */
  onOwnerPreempt: ((terminalId: string) => boolean | void) | null = null

  /**
   * The pane's rows reaching further back than a mirror's viewport: where a
   * permission box taller than the screen keeps its top (shared/wait-about.ts).
   * Null: such a box shows what the screen has of it.
   */
  paneHistory: ((terminalId: string) => Promise<string | null>) | null = null

  /**
   * All injectable for tests; store null = in-memory only. The lease defaults
   * to the process-wide instance so production shares ONE set of holds with
   * askTerminal and the dispatch delivery legs — a private lease would
   * reserve nothing.
   */
  constructor(
    private summarize: TurnSummarizer = summarizeTurn,
    private store: TurnStore | null = null,
    private lease: ProducerLease = defaultProducerLease(),
    /**
     * Would the summarizer attempt a request right now? Checked BEFORE any
     * work — no record picked, no output diffed — so an open breaker costs
     * a tick nothing, and no log line. Defaults to always ready so a test's
     * injected summarizer is the whole truth; index.ts wires sousReadiness.
     */
    private sousReady: () => SousReadiness = () => 'ready'
  ) {
    super()
    // THE ONLY WRITER LEFT (T4). Derived from the reader rather than injected
    // so every existing construction — `new TurnTracker(summarize, store)` —
    // keeps persisting a scrape-owned history to the same two directories,
    // and so the writer can read what is already there through the same
    // parser that will read it back.
    //
    // THE DIRECTORIES ARE CHECKED AT RUNTIME, not just typed. Tests pass
    // partial fakes for `store` (`{ load: () => disk } as never`), and
    // ScrapeHistoryStore's defaults are the OWNER'S ~/.cookrew — a fake with
    // no `dir` would have made a unit test write into the real ledger. A
    // store that cannot say where it lives gets no writer.
    const dir = (store as Partial<TurnStore> | null)?.dir
    const annotations = (store as Partial<TurnStore> | null)?.annotationsDir
    this.scrapeHistory =
      store !== null && typeof dir === 'string' && typeof annotations === 'string'
        ? new ScrapeHistoryStore(dir, annotations, store)
        : null
  }

  /**
   * Durable history for 'scrape' sources ONLY (scrape-history.ts). Null when
   * this tracker holds no store at all (tests: in-memory).
   */
  private scrapeHistory: ScrapeHistoryStore | null

  /**
   * WHERE A SOUS TITLE AND A SEEN-AT GO NOW (T4).
   *
   * They used to be two fields on a stored TurnRecord, written back into the
   * ledger this tracker no longer writes. They are marks: the two things about
   * a checkpoint that are NOT in the transcript, keyed by the identity the
   * stream assigns. Wired in index.ts to StreamService.writeMark; null in a
   * test, and in the window before the stream service exists, in which case a
   * title still shows on the live card and simply is not durable.
   *
   * A property rather than a constructor argument because the stream service
   * is composed after this tracker — and because a mark is a nicety: a tracker
   * that cannot write one must still take turns.
   */
  /** The durable sink; returning false means the mark was not written. */
  onMark: ((terminalId: string, patch: MarkPatch) => boolean | void) | null = null

  /**
   * Completed turns per terminal. Kept OUTSIDE `tracked` so history survives
   * untrack/re-track cycles (workspace switches reattach the same tmux
   * session). It is NOT dropped on kill (the R2 recovery net keeps it as a
   * session-matching signal); clearHistory remains for explicit purges only.
   * Backed by TurnStore files (~/.cookrew/turns) so restarts keep it too —
   * terminal ids are stable across runs.
   *
   * TRACKER-PRIVATE MUTABLE BUFFERS (Sol r5 P1). The arrays in this map are
   * never handed outside this class: the delta path (applyHistoryDelta)
   * appends/edits them IN PLACE so one new turn on an N-turn history costs
   * O(delta), not an O(N) copy of the untouched prefix. That is the one
   * sanctioned bend of the repo's immutability rule, and it is safe precisely
   * because the buffer is never shared — every external read goes through
   * history(), which hands out a memoized point-in-time copy (`snapshots`).
   * Every non-delta write (reconcile, rewind fallback, scrape append,
   * seen/title edits) still swaps in a fresh array via setHistory().
   */
  private histories = new Map<string, TurnRecord[]>()

  /**
   * terminalId → the point-in-time copy history() last handed out.
   * Invalidated on EVERY change, full or delta, so snapshot identity tracks
   * content identity: the same reference while nothing changed, a new one
   * after any change — exactly the contract SessionTurnSync's watch()
   * re-adopt relies on when it compares `history(id) === prior.history` to
   * prove the tracker still holds what it captured at suspend time. A caller
   * holding a snapshot never sees it mutate under it.
   */
  private snapshots = new Map<string, TurnRecord[]>()

  /**
   * terminalId → the session file a PROVEN rotation just moved it onto, until
   * that file's first reconcile spends it. See declareRotation for why the
   * licence is keyed to a file and consumed rather than left standing.
   */
  private rotatedInto = new Map<string, string>()

  /**
   * Terminals whose DURABLE history is written by the session file, not by
   * this tracker (step 4: narrow the scrape). SessionTurnSync owns this flag
   * and sets it only after a reconcile has actually landed — never from the
   * harness declaration alone.
   *
   * That distinction is the whole safety property. Between spawn and the
   * first session-file write there is a real window in which the file cannot
   * record anything yet; a terminal flagged on its harness's say-so would
   * record NOTHING in that window and lose those turns silently. Default is
   * scrape, so the only way to switch a terminal off the scrape is for
   * something to have proven the file path works for it.
   */
  private fileBacked = new Set<string>()
  /**
   * Terminals whose session file is WATCHED but has not proven itself yet (a fresh
   * --session-id boot, a rebind). The scrape covers that window live, but writes
   * nothing to disk: the window's turn lands in the file as soon as it exists, while
   * a scrape line written now outlives it. On 12-10 a Claude agent whose
   * UserPromptSubmit hooks ran 11 s left "✻ Moseying… (running hooks)" in the ledger
   * as its reply, and every restart read that back as DONE until the file was read.
   * Bounded by AWAIT_FILE_GRACE_MS: a file that never comes (a wrong session ref) is
   * no file, and the scrape is that agent's only record again. Value = since when.
   */
  private awaitingFile = new Map<string, number>()
  /** terminalId → the owner's last submitted words. Outlives untrack, as the pane and its box do. */
  private ownerSent = new Map<string, SentWords>()
  /** Terminals rested on a turn their file had not closed: the rest lands when it does (restOf). */
  private owedRest = new Set<string>()

  /**
   * terminalId → the dispatch its NEXT completed turn answers (v4 §3). Set by
   * the dispatch service just before the prompt goes out and consumed on the
   * first eligible turn end.
   */
  private pendingDispatch = new Map<string, PendingDispatch>()

  /**
   * terminalId → the EXACT prompt a confirmed native delivery carried
   * (noteDispatchDelivered), waiting for its turn to open. The native path
   * writes nothing through the PTY input stream, so without this fact the
   * scrape can only recover the prompt from a rendered echo — which a TUI
   * collapses ("[Pasted text #1 …]") or truncates, leaving the closer's
   * prompt-identity proof unprovable. Consumed when a turn opens within
   * DELIVERED_PROMPT_WINDOW_MS; cleared with the dispatch it served.
   * `dispatchId` records the generation that minted the fact, so retraction
   * is scoped: only the minting dispatch may take its own fact back.
   */
  private deliveredPrompt = new Map<
    string,
    { prompt: string; at: number; dispatchId: string }
  >()

  /**
   * terminalId → ORDERED queue of exchanges whose latency the scrape has
   * already emitted publicly, on a FILE-BACKED terminal. The file closer
   * matching one of these exchanges still closes the dispatch but flags the
   * event `latencyReported` so the sample is never counted twice.
   *
   * Identity is the observation's PROMPT (exact bytes) plus monotonic order,
   * reconciled to the durable record's uuid when the reconcile lands it —
   * NEVER a free timestamp window (Sol r4 P1): a five-second slack let an
   * owner turn near the dispatch turn consume the dispatch's sample.
   * Observations are consumed in queue order by the first record they
   * actually identify; unmatched ones are retained until SCRAPE_EMIT_TTL_MS
   * past their OBSERVATION time.
   *
   * IN-MEMORY ONLY, deliberately (Sol r5 P1c): this queue is telemetry
   * dedupe, not billing state — nothing here decides whether a dispatch is
   * charged or closed. A restart between the scrape's public emission and
   * the durable closure loses the queue and costs at most one duplicate
   * latency sample, which is honest and self-limiting; persisting it would
   * buy nothing but a stale guess to be wrong with later.
   *
   * RESTART-LOCAL AT-MOST-ONCE IS THE METRIC CONTRACT (Sol r6 P2, by
   * documented decision rather than persistence): within one process
   * lifetime an exchange's latency rides at most one public 'turn' event;
   * the emission-to-durable-closure window ACROSS a restart is explicitly
   * excluded from that claim. Any analysis validating the design against the
   * latency tail must exclude samples whose exchange spans a restart, not
   * lean on this queue surviving one.
   */
  private scrapeEmitted = new Map<string, ScrapeObservation[]>()

  /**
   * terminalId → epoch ms a turn was OBSERVED to open whose finality has not
   * yet been observed (v5 A4). Deliberately OUTSIDE `tracked`, surviving
   * untrack: a workspace switch drops the live scrape state, and this fact is
   * what still says "work is in flight here" to holdOpen. Set on turn open
   * and on a confirmed native delivery; cleared on parser finality
   * (replaceHistory final tail / completeFromHistory), scrape-observed turn
   * end, dispatch interruption (clearDispatch), process exit and removal.
   */
  private openTurnFacts = new Map<string, number>()

  /** Paced Sous title-backfill pump for historical untitled records. */
  private backfillTimer: NodeJS.Timeout | null = null
  private backfillInFlight = false
  /** Last backfill attempt per record ("terminalId:index" → epoch ms). */
  private backfillAttempt = new Map<string, number>()
  /** Consecutive failed attempts per record: the exponent of its cooldown. */
  private backfillFailures = new Map<string, number>()

  /**
   * Completed turns for a terminal, oldest first (lazy-loaded from disk) — a
   * memoized POINT-IN-TIME copy, never the tracker-private buffer (see
   * `histories`/`snapshots`). Copy-on-read is the price of the O(delta)
   * append: a shallow slice per changed read, against deep prefix copies plus
   * full persistence scans per append before.
   */
  history(terminalId: string): TurnRecord[] {
    const memo = this.snapshots.get(terminalId)
    if (memo) return memo
    const snapshot = [...this.liveHistory(terminalId)]
    this.snapshots.set(terminalId, snapshot)
    return snapshot
  }

  /**
   * Whether history() answers from memory. False means the answer is a first
   * read of the ledger: a whole parse on this thread (turn-history-asks.ts).
   */
  historyHeld(terminalId: string): boolean {
    return this.histories.has(terminalId)
  }

  /** The tracker-private live buffer (lazy-loaded). NEVER handed outside. */
  private liveHistory(terminalId: string): TurnRecord[] {
    const cached = this.histories.get(terminalId)
    if (cached) return cached
    const loaded = this.store?.load(terminalId) ?? []
    this.histories.set(terminalId, loaded)
    return loaded
  }

  /**
   * The DURABLE history — what the ledger file says, not what this tracker
   * remembers saying.
   *
   * The reconcile aligns and merges against this, and the distinction is the
   * whole of CRITICAL-1: `histories` is a cache, and after a lineage restore it
   * held the pre-restore 16 while disk held 613. Aligning against the cache
   * found the head at index 1, shifted nothing, and wrote 16 records as the
   * whole truth.
   *
   * The read is UNCONDITIONAL — no "has anything changed?" guard in front of
   * it, and the first attempt at one is why. It asked the store whether anyone
   * had written the file behind ITS back, which reports a restore performed
   * THROUGH the store as nothing-to-see; the round-2 probe went straight back
   * to 16 records past a guard that was working exactly as written. The cost
   * that guard existed for is paid inside TurnStore.load instead, where the
   * question is about the file rather than about who wrote it: a stat, and a
   * parse only when the bytes moved.
   *
   * The result is ADOPTED into `histories` rather than merely returned. If the
   * durable record disagrees with this tracker's copy, the durable one is the
   * record by definition, and leaving the stale copy in place would hand the
   * same wrong prefix to the very next reconcile.
   */
  private durableHistory(terminalId: string): TurnRecord[] {
    if (!this.store) return this.liveHistory(terminalId)
    const durable = this.store.load(terminalId)
    this.setHistory(terminalId, durable)
    return durable
  }

  /**
   * DECLARE that a terminal's next reconcile of `sessionFile` CONTINUES the
   * ledger it already has, rather than replacing it.
   *
   * The compact case, and the second way the owner's history dies. A compact
   * rotates the agent onto a fresh transcript whose turns carry uuids the
   * ledger has never seen, so the reconcile cannot anchor the run and replaces
   * the whole history with it: a restored 613 becomes 1 the first time the
   * agent compacts. The merge fix does not reach this, because there is no
   * shared turn to merge on.
   *
   * WHY THIS IS A FACT AND NOT AN INFERENCE. The only caller is the rotation
   * migration (SessionTurnSync.rebind), reached only from
   * commitRotatedClaudeSession, and only after resolveRotationChain proved the
   * chain — claude's own declared compact_boundary where it speaks, a guarded
   * replay overlap only where it does not, and NULL on any ambiguity: two
   * claimants, a head disagreeing with its filename, a foreign cwd, a hop past
   * the cap — followed by rotationCommitVerdict re-reading the store to refuse
   * a binding that moved or a hop another node claims. That is the same
   * evidence standard the lineage walk holds itself to. A rotation is the same
   * conversation continuing in a new file; this lets the ledger say so.
   *
   * KEYED TO THE FILE, and consumed when that file is reconciled. Arming a
   * bare "next reconcile continues" would fire on whichever run arrived first
   * — a late reconcile of the OLD transcript would spend the licence and leave
   * the successor to destroy the ledger anyway. A standing flag would be worse
   * still: records without uuids never anchor, so every scraped non-Claude
   * agent would concatenate its history on every single reconcile.
   */
  declareRotation(terminalId: string, sessionFile: string): void {
    this.rotatedInto.set(terminalId, sessionFile)
  }

  /** Wholesale replacement — every non-delta write path lands through this. */
  private setHistory(terminalId: string, records: TurnRecord[]): void {
    this.histories.set(terminalId, records)
    this.snapshots.delete(terminalId)
  }

  /** History length without materializing a snapshot (activity hot path). */
  private historyCount(terminalId: string): number {
    return this.liveHistory(terminalId).length
  }

  /**
   * Session-file reconcile (SessionTurnSync): replace a terminal's history
   * with records derived from its Claude session JSONL — the source of truth
   * for session-bound terminals. Sous titles and the acknowledge-on-view
   * marker carry over per the EXACT SAME EXCHANGE: by message uuid when the
   * record has one (survives an index shift when a mid-history turn is
   * rewound; a reused index with a new uuid does NOT inherit), else by
   * index + prompt for legacy records without a uuid. Shrinking is expected:
   * after /rewind the rewound turns disappear so counts match reality.
   */
  replaceHistory(
    terminalId: string,
    rawRecords: TurnRecord[],
    source: { sessionFile?: string } = {}
  ): void {
    /**
     * THE COUNTER DERIVES FROM THE RECORD — the DURABLE one.
     *
     * A transcript numbers its own turns from 1; the ledger knows where this
     * run actually sits. Aligning against the in-memory history was not enough,
     * and the failure was live: it still held the pre-restore 16 while disk
     * held 613. The head matched at index 1, nothing shifted, 16 were written —
     * and a full save treats its argument as the whole truth, so the other 597
     * died in the ledger and the annotation sidecar together.
     *
     * That is this lane's own defect one layer deeper: fixing the counter is
     * worth nothing if the thing it derives from is itself a cache that can
     * disagree. durableHistory() re-reads when, and only when, the file moved.
     *
     * IT IS RESOLVED BEFORE `previous` IS TAKEN, deliberately. durableHistory
     * ADOPTS a foreign write, and the carryover maps below are the reason that
     * ordering matters: built from a copy we have just declared is not the
     * record, they would look for the prior version of each incoming turn in a
     * history that no longer exists, and a title would fail to carry — or carry
     * from the wrong turn — on the one reconcile after a restore.
     *
     * MEDIUM-3, WRITTEN DOWN WHERE IT BITES: this is the LIVE renumber path and
     * it has NO version-pin check. refuseRenumber() exists and is wired into
     * planRecovery, but planRecovery is the offline tool — a node carrying pins
     * is renumbered right here, silently, which is the exact thing the refusal
     * was written to prevent. Pins are keyed by checkpoint index
     * (version-pin.ts atIndex, persisted by pin-store.ts), so a shift moves
     * every one of them onto a different checkpoint with no error. No node
     * carries a pin today, which is the only reason this is a comment and not
     * an incident. Before pins ship: consult refuseRenumber here and decline
     * the shift, or re-key pins by checkpoint uuid.
     */
    const durable = this.durableHistory(terminalId)
    const previous = this.liveHistory(terminalId)
    /**
     * MERGE, DO NOT REPLACE. The run is authority from the anchor onward and
     * silent about everything before it; `kept` is that untouched prefix, and
     * it is re-attached at the commit rather than pushed through the pipeline
     * below. Two reasons, and the second is the load-bearing one:
     *
     *  - COST. The carryover, in-flight stamp and phantom dedupe are O(records)
     *    and run on every reconcile. Passing 613 through them to re-derive the
     *    597 that did not change would put the whole ledger on the main thread
     *    per turn — the exact stall this lane was told not to trade for.
     *  - MEANING. Those passes exist to reconcile an incoming parse against
     *    what the tracker held. The prefix is not incoming and was not parsed;
     *    there is nothing to reconcile it against, and running it through a
     *    carryover keyed on the stale in-memory copy is how a title moves onto
     *    a turn it was not written about.
     */
    // SPEND the rotation licence, if this is the file it was issued for. Taken
    // whether or not the merge ends up needing it: a successor that DOES share
    // a turn with the ledger anchors normally, and a licence left armed past
    // its own file is one an unrelated later run could spend.
    const continues =
      source.sessionFile !== undefined && this.rotatedInto.get(terminalId) === source.sessionFile
    if (continues) this.rotatedInto.delete(terminalId)
    const { kept, aligned: records } = mergeOntoLedger(durable, rawRecords, { continues })
    const byUuid = new Map(previous.filter((r) => r.uuid).map((r) => [r.uuid, r]))
    const byIndex = new Map(previous.map((r) => [r.index, r]))
    const merged = records.map((record) => {
      const prior = matchPrior(record, byUuid, byIndex)
      if (!prior) return record
      // Same exchange: carry over what the reconcile source can't know —
      // the Sous title and the acknowledge-on-view read marker.
      return {
        ...record,
        ...(prior.title !== undefined ? { title: prior.title } : {}),
        ...(prior.seenAt !== undefined ? { seenAt: prior.seenAt } : {}),
        // Screen offsets exist only on live-scraped records — the session
        // file has no screen coordinates, so the reconcile must keep them.
        ...(prior.scrollLine !== undefined ? { scrollLine: prior.scrollLine } : {})
      }
    })
    const stamped = this.stampInFlightScrollLine(terminalId, merged)
    // No cap. History used to be trimmed because every save rewrote the whole
    // file; the store appends now, so keeping all of it costs one line per
    // turn. Conductor had 220 checkpoints trimmed away under the old limit.
    const deduped = dedupePhantomEchoes(stamped)
    this.commitReconciled(terminalId, kept.length > 0 ? [...kept, ...deduped] : deduped)
  }

  /**
   * Apply one INCREMENTAL history change (I3 — the parser lane emits deltas,
   * this side applies them). The point is bounded work per append: only the
   * affected records are touched — no full-map carryover rebuild, no
   * whole-history dedupe. Every observer of replaceHistory (open-turn-fact
   * clearing, scrape-observation reconcile, the dispatch-closure scan reading
   * this.histories, the store save) sees a delta-applied history identically.
   *
   * - append (per the shared apply contract): splice at
   *   `records[0].index - 1` — always |H| (pure concat) or |H|-1 (the
   *   finalized RE-CARRY of the previously-emitted open tail) — then dedupe
   *   only the BOUNDARY window (the one neighborhood a split-echo phantom
   *   can span; dedupePhantomEchoes carries title/seenAt onto the surviving
   *   uuid record itself). Genuinely new records have no prior to carry
   *   from, so the incremental path skips the full matchPrior pass by
   *   construction; the re-carried tail inherits from the record it
   *   supersedes.
   * - tail: replace the last record in place, carrying over what the emitter
   *   cannot know (title/seenAt/scrollLine) from the record it replaces —
   *   same-exchange only (a uuid mismatch is not a tail update; fall back to
   *   the full reconcile).
   * - reset: the accumulator rewrote/branched — fall back to replaceHistory
   *   over fullRecords(), the one path allowed to cost O(history).
   *
   * Any delta whose premise does not hold against the tracker's actual
   * history (positions drifted, foreign records interleaved) falls back to
   * the full reconcile rather than guessing.
   *
   * O(delta) IN THE BUFFER (Sol r5 P1, narrowed by one-stream T4): both
   * incremental kinds MUTATE the tracker-private buffer in place — the
   * untouched prefix is never copied (see `histories` for why that bend of
   * the immutability rule is safe). The other half of that sentence used to
   * be "and hand TurnStore.scheduleDelta the exact changed records"; there is
   * no delta save, and no save, because a record landing here was derived
   * from a transcript that is still on disk. What remains O(delta) is the
   * work this process actually does per turn.
   */
  applyHistoryDelta(
    terminalId: string,
    delta: HistoryDelta,
    fullRecords: () => TurnRecord[],
    source: { sessionFile?: string } = {}
  ): void {
    /**
     * THE PREMISE OF EVERY INCREMENTAL APPLY: MY COPY IS THE RECORD.
     *
     * It used to be checked against the durable ledger — viewIsStale for a
     * file that moved, count for a second writer inside this process — because
     * a lineage restore wrote that ledger behind this tracker and turned a
     * 542-record history into 23 forty-five seconds later.
     *
     * BOTH CHECKS ARE GONE AT T4, and the reason is that the thing they
     * watched no longer exists. The ledger is frozen at the migration: nothing
     * writes it for a file-backed card, and the two tools that used to
     * (ledger-rebuild's rebuildLedgerInto, lineage-recover's renumbering
     * restore) are deleted with it. Left in place they would have been worse
     * than useless — the durable count stops moving while this history grows,
     * so the guard would have been TRUE from the first turn after the
     * migration and forced the O(history) full reconcile on every single
     * append, forever. A stale guard that fires always is not a safety net.
     *
     * The premises that remain are the ones about this apply: positions
     * drifted, foreign records interleaved, an emitter's tail that is not
     * ours. Each still falls back to the full reconcile rather than guessing.
     */
    if (delta.kind === 'reset') {
      this.replaceHistory(terminalId, fullRecords(), source)
      return
    }
    const previous = this.liveHistory(terminalId)
    if (delta.kind === 'tail') {
      const replaced = previous[previous.length - 1]
      // No tail to replace, or the emitter's idea of the tail is not ours
      // (index/uuid mismatch = a different exchange): the incremental
      // premise failed, so take the honest full path instead of guessing.
      if (replaced === undefined || !sameExchange(delta.record, replaced)) {
        this.replaceHistory(terminalId, fullRecords())
        return
      }
      const landed = this.stampInFlight(terminalId, carryOverOnto(delta.record, replaced))
      previous[previous.length - 1] = landed
      this.commitDelta(terminalId, [landed])
      return
    }
    if (delta.records.length === 0) return
    const at = delta.records[0].index - 1
    // The contract admits exactly two landing slots: past the tail, or ON
    // the tail (its finalized re-carry). Anything else means this tracker's
    // history has drifted from the emitter's (extra scrape rows, a missed
    // take) — re-read the whole projection.
    if (at !== previous.length && at !== previous.length - 1) {
      this.replaceHistory(terminalId, fullRecords())
      return
    }
    const replaced = at === previous.length - 1 ? previous[at] : undefined
    if (replaced !== undefined && !sameExchange(delta.records[0], replaced)) {
      this.replaceHistory(terminalId, fullRecords())
      return
    }
    const landed =
      replaced === undefined
        ? delta.records
        : [carryOverOnto(delta.records[0], replaced), ...delta.records.slice(1)]
    // Dedupe touches ONLY the boundary window: the last kept record plus the
    // landed ones — the only neighborhood a phantom twin can span.
    const boundary = Math.max(0, at - 1)
    const expected = at - boundary + landed.length
    const window = dedupePhantomEchoes([...previous.slice(boundary, at), ...landed])
    previous.length = boundary
    previous.push(...window)
    const lastAt = previous.length - 1
    if (lastAt >= 0) previous[lastAt] = this.stampInFlight(terminalId, previous[lastAt])
    if (window.length !== expected) {
      // The boundary dedupe dropped a phantom twin: a shrink. Nothing is
      // written either way now (T4) — this branch survives only because the
      // observers below must see the shrunk history, not the delta's shape.
      this.snapshots.delete(terminalId)
      this.afterCommit(terminalId, previous)
      return
    }
    this.commitDelta(terminalId, previous.slice(boundary))
  }

  /**
   * The full-reconcile landing: adopt the fresh array wholesale, schedule the
   * full save, and run the shared observers.
   */
  private commitReconciled(terminalId: string, records: TurnRecord[]): void {
    this.setHistory(terminalId, records)
    // NOTHING IS WRITTEN HERE ANY MORE (T4). This is the SESSION-FILE
    // reconcile: every record landing through it was derived from a transcript
    // that is still on disk, and the stream derives the same rows from the
    // same bytes. The second copy this used to save is what made a compact
    // renumber 400 checkpoints out of reach.
    this.afterCommit(terminalId, records)
  }

  /**
   * The delta landing: the tracker-private buffer was already mutated in
   * place (the whole point — no prefix copy), so this only invalidates the
   * point-in-time snapshot and runs the shared observers.
   *
   * THE PUBLISH-BEFORE-DURABLE GAP CLOSED WITH THE WRITER (T4). This is where
   * the note about afterCommit running ahead of a debounced write used to be:
   * scheduleDelta queued the bytes for ~300ms and could then REFUSE them on a
   * stale premise, so an activity push could describe a turn that never
   * reached disk. Nothing is queued and nothing is refused now — the record
   * this publishes was derived from a transcript that was on disk before this
   * function was called.
   */
  private commitDelta(terminalId: string, _changed: TurnRecord[]): void {
    const records = this.liveHistory(terminalId)
    this.snapshots.delete(terminalId)
    // The delta save is gone with the full one (T4) — same reason, same path.
    // The parameter stays because every caller names its change, and a caller
    // that stops naming it is a caller that has stopped knowing what changed.
    this.afterCommit(terminalId, records)
  }

  /**
   * The shared landing for a reconciled history, full or delta: resolve the
   * A4 open-turn fact against the new tail, bind scrape latency observations
   * to their durable records, and push. Every observer here sees a
   * delta-applied history identically to a full-reconciled one.
   */
  private afterCommit(terminalId: string, records: TurnRecord[]): void {
    // THE TRANSCRIPT WITNESS (Sol r11 P0-2/P0-3): the reconcile just landed
    // durable records from the harness's own session file — the downstream
    // proof that a submit crossed the pane and was consumed. This, not the
    // local input echo, is what settles the input-provenance WAL.
    this.witnessProvenanceConsumption(terminalId, records)
    this.reconcileScrapeObservations(terminalId, records)
    // Parser finality clears the A4 open-turn fact (v5 A4): a FINAL tail
    // covering the observed open (file prompt-entry time within slack of the
    // observation) means the in-flight turn ended and was durably recorded.
    // A final tail OLDER than the fact is a previous exchange — the observed
    // turn's own record has not landed yet, so the fact stands.
    const tail = records[records.length - 1]
    const openedAt = this.openTurnFacts.get(terminalId)
    if (
      tail !== undefined &&
      openedAt !== undefined &&
      tail.final === true &&
      openedAt <= tail.startedAt + DISPATCH_ARM_SLACK_MS
    ) {
      this.openTurnFacts.delete(terminalId)
    }
    // A read tail is the one the rest was taken over: what is owed is still to come.
    if (tail?.final === true && tail.seenAt === undefined && this.owedRest.delete(terminalId)) this.settleRest(terminalId, tail)
    const t = this.tracked.get(terminalId)
    if (t && tail !== undefined) this.takeFiledWords(t, tail)
    // A wait read off the reply before its record landed: the file ended the turn, so it goes on to its end.
    if (t?.phase === 'waiting' && this.blockedIsStale(t)) this.leaveWait(t)
    if (t) this.push(t)
    this.ensureBackfillPump()
  }

  /**
   * Settle the input-provenance WAL against durable transcript records (Sol
   * r11 P0-2/P0-3). A record whose turn OPENED at/after the fact's mark time
   * proves the shared box was consumed by a real submit the harness itself
   * recorded — the downstream witness the local echo can never be. For
   * 'dispatch-delivery' facts the delivered bytes themselves also identify
   * the consuming record (promptAnswersDispatch — the dispatch plane's one
   * prompt-identity rule), within the same clock slack the dispatch closers
   * use. Contamination is exempt: its only exit is proven pane death.
   *
   * Bounded like the dispatch closure scan: records are time-ordered, so the
   * walk stops at the first record older than the mark window.
   */
  private witnessProvenanceConsumption(
    terminalId: string,
    records: readonly TurnRecord[]
  ): void {
    const fact = this.lease.provenanceDetail(terminalId)
    if (fact === null || fact.kind === 'contaminated') return
    for (let i = records.length - 1; i >= 0; i -= 1) {
      const record = records[i]
      const since = fact.markedAt - DISPATCH_ARM_SLACK_MS
      if (record.endedAt < since) break
      const witnessed =
        // Opened at/after the mark: whatever sat in the box rode that
        // submit (strict — no slack on this side, because a turn already
        // running when the mark landed must never vouch for it)…
        record.startedAt >= fact.markedAt ||
        // …unless that running turn took these exact bytes in: the box was emptied into it.
        (fact.kind === 'dispatch-delivery' && fact.prompt !== undefined && answersDispatch(record, fact.prompt, since))
      if (witnessed) {
        this.lease.witnessConsumed(terminalId)
        return
      }
    }
  }

  /**
   * The scrape-authority fallback witness (Sol r11 P0-2): a terminal with no
   * session file has no transcript, but a turn the scrape watched SETTLE —
   * agent output flowed and went quiet — is still downstream evidence that a
   * submit at/after the mark was consumed and processed. Without this, a
   * scrape-only dispatch target would keep its everyone-blocking residue
   * until retirement. File-backed terminals never take this path: their
   * reconcile owns the witness.
   */
  private witnessSettledScrapeTurn(terminalId: string, startedAt: number): void {
    const fact = this.lease.provenanceDetail(terminalId)
    if (fact === null || fact.kind === 'contaminated') return
    if (startedAt >= fact.markedAt) this.lease.witnessConsumed(terminalId)
  }

  /**
   * Regenerate Sous titles for records that reconciled in without one — the
   * historical turns whose title was lost from disk before carryover existed,
   * and any turn Sous never got to title. Carryover keeps the records that DID
   * hold a title; this fills only genuine gaps.
   *
   * PACED, not burst: one record per tick, single-flight. A tight sequential
   * loop over dozens of records trips the summarizer's down-cooldown on the
   * first slow/failed call and nulls out the whole rest of the pass — this
   * pump instead attempts one record every BACKFILL_TICK_MS, so a cooldown
   * only costs the next tick. Oldest untitled first (Conductor T1 before its
   * later turns); a per-record retry cooldown keeps one unfittable or
   * down-Sous record from starving the others. Independent of reconcile, so
   * idle agents' histories backfill too. Stops itself when nothing is left.
   */
  private ensureBackfillPump(): void {
    if (this.backfillTimer || !this.hasUntitled()) return
    this.backfillTimer = setInterval(() => void this.backfillTick(), BACKFILL_TICK_MS)
    this.backfillTimer.unref?.()
  }

  private stopBackfillPump(): void {
    if (this.backfillTimer) clearInterval(this.backfillTimer)
    this.backfillTimer = null
  }

  private hasUntitled(): boolean {
    for (const records of this.histories.values()) {
      if (records.some((r) => r.title === undefined && (r.reply.length > 0 || r.prompt.length > 0))) {
        return true
      }
    }
    return false
  }

  /** Oldest untitled record not attempted within the retry cooldown. */
  private nextBackfill(): { terminalId: string; record: TurnRecord; key: string } | null {
    const now = Date.now()
    for (const [terminalId, records] of this.histories) {
      for (const record of records) {
        if (record.title !== undefined) continue
        if (record.reply.length === 0 && record.prompt.length === 0) continue
        const key = `${terminalId}:${record.index}`
        if (now - (this.backfillAttempt.get(key) ?? 0) < this.backfillCooldown(key)) continue
        return { terminalId, record, key }
      }
    }
    return null
  }

  private countBackfillFailure(key: string): number {
    const failures = (this.backfillFailures.get(key) ?? 0) + 1
    this.backfillFailures.set(key, failures)
    return failures
  }

  /** 60 s after the first failure, 2 min after the second, 4 min … capped. */
  private backfillCooldown(key: string): number {
    const failures = this.backfillFailures.get(key) ?? 0
    return Math.min(BACKFILL_RETRY_MS * 2 ** Math.max(0, failures - 1), BACKFILL_RETRY_CAP_MS)
  }

  private async backfillTick(): Promise<void> {
    if (this.backfillInFlight) return
    if (!this.hasUntitled()) {
      this.stopBackfillPump()
      return
    }
    // Breaker open (or the summarizer otherwise busy): skip the tick without
    // picking a record, so nobody's cooldown is spent on a call never made.
    if (this.sousReady() !== 'ready') return
    const next = this.nextBackfill()
    if (!next) return // all untitled are in cooldown — a later tick retries
    this.backfillInFlight = true
    this.backfillAttempt.set(next.key, Date.now())
    try {
      let title: string | null
      try {
        title = await this.summarize({
          prompt: next.record.prompt,
          tools: [],
          lines: next.record.reply.split('\n')
        })
      } catch (error) {
        // A programming error, not Sous (the breaker rethrows only those).
        // It counts as this record's failure so the cooldown grows instead
        // of re-throwing every 60 s forever; the stack is logged once.
        const failures = this.countBackfillFailure(next.key)
        if (failures === 1) console.error(`Sous: title backfill of ${next.key} threw:`, error)
        return
      }
      if (title === null) {
        // Sous down, refused or unusable; retried after a growing cooldown.
        this.countBackfillFailure(next.key)
        return
      }
      this.backfillFailures.delete(next.key)
      this.backfillAttempt.delete(next.key)
      const current = this.histories.get(next.terminalId)
      const live = current?.find((r) => r.index === next.record.index)
      // Skip if the turn was rewound / already titled while we summarized.
      if (!current || !live || live.title !== undefined) return
      if (live.uuid !== next.record.uuid || live.prompt !== next.record.prompt) return
      const updated = current.map((r) => (r.index === next.record.index ? { ...r, title } : r))
      this.setHistory(next.terminalId, updated)
      this.mark(next.terminalId, next.record, { title })
      this.persistScrape(next.terminalId, updated)
      const t = this.tracked.get(next.terminalId)
      if (t) this.push(t)
    } finally {
      this.backfillInFlight = false
    }
  }

  /**
   * scrollLine for the LIVE turn (Magpie E2 gap): Claude writes the prompt
   * entry the moment a turn starts, so the reconcile usually replaces
   * history BEFORE the scraped record — the scrollLine carrier — exists,
   * and the scrape's later append is dropped as a phantom echo. While a
   * turn is in flight, stamp the incoming record that covers it straight
   * from the tracker's live turnStartLine. Guards: only the NEWEST record,
   * only when its prompt matches the live one and its start time is not
   * older than the live turn (a reconcile from a pre-turn write must never
   * inherit the new turn's offset).
   */
  private stampInFlightScrollLine(terminalId: string, records: TurnRecord[]): TurnRecord[] {
    if (records.length === 0) return records
    const last = records[records.length - 1]
    const stamped = this.stampInFlight(terminalId, last)
    if (stamped === last) return records
    return [...records.slice(0, -1), stamped]
  }

  /** The single-record form — the delta path stamps its landed tail with it. */
  private stampInFlight(terminalId: string, last: TurnRecord): TurnRecord {
    const t = this.tracked.get(terminalId)
    const inFlight = t !== undefined && (t.phase === 'thinking' || t.phase === 'waiting')
    if (!t || !inFlight || t.turnStartLine === null) return last
    const covers =
      last.scrollLine === undefined &&
      promptsMatch(t.prompt ?? '', last.prompt) &&
      last.startedAt >= t.turnStartedAt - IN_FLIGHT_STAMP_SLACK_MS
    return covers ? { ...last, scrollLine: t.turnStartLine } : last
  }

  /**
   * Acknowledge-on-view: 'replied' (TURN COMPLETE) means UNREAD, and it
   * demotes to 'idle' exactly when the user views the result — the terminal
   * overlay mounts (desktop zoom / phone popout) or the next prompt starts a
   * new turn. Prompt, reply and title stay untouched so READY keeps showing
   * the exchange; only the fresh-result emphasis drops. Never a TTL — unread
   * results must not silently expire — and never from any other phase (a
   * glance must not end a live or waiting turn).
   */
  seen(terminalId: string): void {
    const t = this.tracked.get(terminalId)
    // No mirror here (a card read on a watch, a phone): the ledger still says
    // unread, and only this read can settle it. Every reader still holds the
    // 'replied' it was told, so it is told again.
    if (!t) {
      this.markLastRecordSeen(terminalId)
      this.announce({ ...this.paneActivity(terminalId), agent: true })
      return
    }
    if (t.phase !== 'replied') {
      // A live turn is never read by a glance. But a FINISHED reply can be unread on the
      // ledger while the mirror rests on something else (a card asleep: the app reads its
      // unread from the ledger). Returning here wrote nothing, so the app hid it in memory
      // and every restart brought it back (owner 12-10). Keep that read.
      if (t.phase === 'idle' && this.liveHistory(terminalId).at(-1)?.final === true) this.markLastRecordSeen(terminalId)
      return
    }
    t.phase = 'idle'
    this.markLastRecordSeen(terminalId)
    this.push(t)
  }

  /**
   * Acknowledge exactly one finished checkpoint, by the identity the stream
   * gives it (a phone's Chat can display a transcript record this tracker
   * never mirrored). The mark is written FIRST; memory moves only after it
   * landed, and a newer live reply is never demoted by an older turn's read.
   */
  markCheckpointSeen(terminalId: string, identity: string, seenAt: number): boolean {
    if (this.onMark === null) return false
    let wrote: boolean | void
    try {
      wrote = this.onMark(terminalId, { identity, seenAt })
    } catch (error) {
      console.error(`[turns] mark write for ${terminalId} failed:`, error)
      return false
    }
    if (wrote === false) return false
    const history = this.liveHistory(terminalId)
    const at = history.findIndex((record) => migrationIdentityOf(record) === identity)
    if (at >= 0 && history[at].seenAt === undefined) {
      const updated = history.map((record, index) => (index === at ? { ...record, seenAt } : record))
      this.setHistory(terminalId, updated)
      this.persistScrape(terminalId, updated)
      const last = at === history.length - 1
      const t = this.tracked.get(terminalId)
      if (last && t?.phase === 'replied') {
        t.phase = 'idle'
        this.push(t)
      } else if (last) {
        this.announce({ ...this.paneActivity(terminalId), agent: true })
      }
    }
    return true
  }

  /** Persist the read marker so unread state survives restarts/switches. */
  private markLastRecordSeen(terminalId: string): void {
    this.markHistorySeen(terminalId, this.liveHistory(terminalId).length - 1, Date.now())
  }

  private markHistorySeen(terminalId: string, index: number, seenAt: number): void {
    const history = this.liveHistory(terminalId)
    const record = history[index]
    if (!record || record.seenAt !== undefined) return
    const updated = history.map((entry, at) => at === index ? { ...entry, seenAt } : entry)
    this.setHistory(terminalId, updated)
    this.mark(terminalId, record, { seenAt })
    this.persistScrape(terminalId, updated)
  }

  /** The last completed reply is a read-through marker for the old round.
   * Do not mark an open checkpoint, including a new prompt the file already saw. */
  private acknowledgePreviousRound(t: TrackedTerminal, prompt: string, start: number): void {
    if (t.phase === 'thinking' || t.phase === 'waiting' || isHarnessNotice(prompt) ||
      prompt.startsWith('This session is being continued from a previous conversation')) return
    const id = t.session.terminalId
    const previous = this.liveHistory(id).findLastIndex((record) =>
      record.startedAt < start && record.endedAt <= start && record.reply.trim() !== '' &&
      (record.uuid === undefined || record.final === true)
    )
    if (previous >= 0) this.markHistorySeen(id, previous, start)
  }

  /**
   * Declare where a terminal's durable history comes from. Called by
   * SessionTurnSync: 'file' after a reconcile lands, 'awaiting' when the watch
   * starts or rebinds (a new session file has to prove itself again: scraped
   * live, saved nowhere) and 'scrape' when it stops. Everything else — plain
   * shells, scrape-only harnesses — stays on 'scrape', which is the default
   * and needs no call.
   */
  setHistorySource(terminalId: string, source: HistorySource): void {
    if (source === 'file') this.fileBacked.add(terminalId)
    else this.fileBacked.delete(terminalId)
    if (source !== 'awaiting') this.awaitingFile.delete(terminalId)
    else if (!this.awaitingFile.has(terminalId)) this.awaitingFile.set(terminalId, Date.now())
  }

  /**
   * Attribute this terminal's next completed turn to a dispatch (v4 §3).
   *
   * Stamped BEFORE the prompt is submitted, because a fast agent can finish
   * inside the submission call and a correlation applied afterwards would miss
   * its own turn. One dispatch, one turn: the stamp is consumed on use.
   *
   * REFUSES to overwrite a live stamp, returning false. A terminal carries at
   * most one pending dispatch because it produces one turn at a time; taking
   * the second would close the newcomer with the incumbent's turn and leave
   * the incumbent open forever — two dispatches, one answer.
   *
   * `armedAt` is given for a stamp put back after a restart: its own, not now.
   */
  noteDispatch(terminalId: string, dispatchId: string, prompt: string, armedAt: number = Date.now()): boolean {
    const held = this.pendingDispatch.get(terminalId)
    if (held !== undefined) return held.id === dispatchId
    this.pendingDispatch.set(terminalId, { id: dispatchId, prompt, armedAt })
    return true
  }

  /**
   * Is a dispatch stamp armed on this terminal? The HTTP input producers
   * (/input, /ask) serialize on this: a second producer typing into an agent
   * mid-dispatch would interleave two principals' work in one input box AND
   * poison the prompt-identity correlation for both. Local canvas typing is
   * deliberately not gated — the owner at the keyboard outranks the machinery.
   */
  hasArmedDispatch(terminalId: string): boolean {
    return this.pendingDispatch.has(terminalId)
  }

  /**
   * Is a live PTY scrape-tracking this terminal right now? Dispatch
   * acceptance asks this: an agent with neither a file observer nor a scrape
   * has nobody to witness its turn, and accepting work for it would pin a
   * watch on nothing.
   */
  /**
   * Is this card's context full, read off the PTY MIRROR's visible screen —
   * the same text the tracker already watches — never a pane capture. For a
   * card the tracker does not hold, false: "cannot see" is not "full".
   */
  contextFullCached(terminalId: string): boolean {
    const t = this.tracked.get(terminalId)
    if (!t) return false
    try {
      return contextExhausted(t.session.viewportText())
    } catch {
      return false
    }
  }

  isTracked(terminalId: string): boolean {
    return this.tracked.has(terminalId)
  }

  /**
   * Does the tracker believe a turn is running here? Live scrape phase when a
   * PTY is attached; detached, the witnesses include a question seen by the
   * backend gate, herdr's push feed, an armed dispatch (work this app itself
   * submitted), and the OWNED open-turn fact (Sol r4 P1): a switched-away
   * human turn whose status feed went absent is still an observed open — a
   * rotation gate that ignored it would rotate a session out from under work
   * in flight. Gates the staleness report — a quiet file under an agent
   * nobody believes is working is rest, not rotation.
   */
  inTurn(terminalId: string): boolean {
    const t = this.tracked.get(terminalId)
    if (t) return t.phase === 'thinking' || t.phase === 'waiting'
    if (this.backendPhase.get(terminalId)?.phase === 'waiting') return true
    if (this.pendingDispatch.has(terminalId)) return true
    if (this.openTurnFacts.has(terminalId)) return true
    const reported = agentStatus(sessionNameFor(terminalId))
    return reported === 'working' || reported === 'blocked'
  }

  /**
   * Lifecycle end for the owned open-turn fact (Sol r4 P1): the conductor
   * calls this at permanent node removal AND on backend death for every
   * terminal whose pane died — a fact for a turn whose process no longer
   * exists must not hold a watch (or veto a rotation/restore) forever. Also
   * the escape hatch for a stale-rebind resolver that gave up: the fact
   * itself never times out, so ONLY these lifecycle events may end it without
   * observed finality. Clears the waiting delivered-prompt fact with it — a
   * dead pane can no longer open the turn those bytes were for.
   */
  clearOpenTurnFact(terminalId: string): void {
    this.openTurnFacts.delete(terminalId)
    this.deliveredPrompt.delete(terminalId)
  }

  /**
   * Drop a stamp whose dispatch ended without producing a turn (failed
   * delivery, interrupt). Matched on the id so a dispatch that has already
   * been superseded cannot disarm its successor.
   */
  clearDispatch(terminalId: string, dispatchId: string): void {
    const pending = this.pendingDispatch.get(terminalId)
    if (pending?.id !== dispatchId) return
    this.pendingDispatch.delete(terminalId)
    this.deliveredPrompt.delete(terminalId)
    // Interruption ends the A4 fact this dispatch minted — but only ITS fact:
    // an open-turn observation older than the arming belongs to somebody
    // else's still-running exchange and survives the dispatch's death.
    const openedAt = this.openTurnFacts.get(terminalId)
    if (openedAt !== undefined && openedAt >= pending.armedAt) {
      this.openTurnFacts.delete(terminalId)
    }
  }

  /**
   * A native delivery's exact prompt (Sol r2 P1 — the native path never
   * registers input with the live tracker). Called by the dispatch service
   * when submission is CONFIRMED (herdr `done`, or the landing check finding
   * the echo) — and, at a weaker confidence, when delivery was ATTEMPTED and
   * non-delivery was NOT proven (Sol r3 P1-9: the collapsed-echo path, where
   * the prompt usually landed but the screen cannot show it). The tracker
   * treats both grades the same for prompt-of-record purposes: the only turn
   * these exact bytes can open is the dispatched one, and the confidence
   * distinction stays on the dispatch record's `confirmed` flag, not here.
   * If a turn eligible to be the dispatch's answer
   * is ALREADY opening, the delivered text becomes its prompt-of-record
   * immediately — the screen echo is a rendering, this is the fact. Otherwise
   * the fact waits (DELIVERED_PROMPT_WINDOW_MS) for the turn to open, where
   * resumeThinking prefers it over echo recovery. Either way the terminal now
   * carries an observed-turn fact (A4): a confirmed delivery means a turn is
   * opening whether or not any PTY is attached to watch it.
   *
   * SCOPED TO A GENERATION (Sol r5 P1): the call binds to `gen.dispatchId`,
   * and when that dispatch's stamp is no longer armed — settled, cleared, or
   * re-armed for a retry (a newer armedAt) — it is a NO-OP. A blocking
   * native submit can return long after a fast closer consumed the stamp;
   * an unscoped confirmation then minted deliveredPrompt/openTurnFacts for
   * an exchange that already ended, a fact with no future turn to resolve it
   * that held tracking open and could contaminate the next turn's
   * prompt-of-record. The 2-arg form is DEPRECATED — kept only for the
   * conductor's legacy wiring (index.ts noteDelivered) — and binds to
   * whatever stamp is currently armed, with the same fail-closed no-op when
   * none is.
   */
  noteDispatchDelivered(terminalId: string, prompt: string, gen?: DispatchDeliveryGen): void {
    const pending = this.pendingDispatch.get(terminalId)
    // Generation gate: no armed stamp, a stamp belonging to a different
    // dispatch, or a newer arming of the same id all mean the delivery this
    // call confirms is already settled — nothing here may be minted for it.
    if (pending === undefined) return
    if (gen !== undefined) {
      if (pending.id !== gen.dispatchId) return
      if (gen.armedAt < pending.armedAt - IN_FLIGHT_STAMP_SLACK_MS) return
    }
    const t = this.tracked.get(terminalId)
    const inTurn = t !== undefined && (t.phase === 'thinking' || t.phase === 'waiting')
    const ownsLiveTurn = inTurn && t !== undefined && t.turnStartedAt >= pending.armedAt
    if (t !== undefined && ownsLiveTurn) {
      t.prompt = prompt
      t.sawInputThisTurn = true
      t.healedOver = null
      this.openTurnFacts.set(terminalId, t.turnStartedAt)
      return
    }
    // Sol r4 P1 replay: the authoritative bytes arrived AFTER the scrape
    // already settled the turn (the blocking native submit returned late).
    // If that settled turn is eligible (opened after arming) and its
    // recovered prompt was unprovable, it WAS the dispatch's exchange —
    // consume the stamp once, now, instead of stranding the dispatch.
    if (t !== undefined) {
      if (this.replaySettledScrapeClosure(terminalId, t, pending, prompt)) return
    }
    const at = Date.now()
    this.deliveredPrompt.set(terminalId, { prompt, at, dispatchId: pending.id })
    this.openTurnFacts.set(terminalId, at)
  }

  /**
   * The attempted-delivery fact registered before the native submission was
   * DISPROVEN (nonDeliveryProven) — take it back (Sol r4 P1). Matches the
   * exact bytes so a newer, different fact is never collateral, and — scoped
   * like the confirmation (Sol r5 P1) — only the generation that minted the
   * fact may retract it: a successor dispatch delivering the identical bytes
   * is not collateral either. Clears the open-turn fact only when the
   * retracted delivery is what minted it (same clock stamp), never one a
   * real turn opening set.
   */
  retractDispatchDelivered(terminalId: string, prompt: string, gen?: DispatchDeliveryGen): void {
    const fact = this.deliveredPrompt.get(terminalId)
    if (fact === undefined || fact.prompt !== prompt) return
    if (gen !== undefined && fact.dispatchId !== gen.dispatchId) return
    this.deliveredPrompt.delete(terminalId)
    if (this.openTurnFacts.get(terminalId) === fact.at) {
      this.openTurnFacts.delete(terminalId)
    }
  }

  /**
   * One-shot late closure for a SETTLED scrape turn (Sol r4 P1): guarded by
   * scrape authority (the file closer owns file-backed terminals), armedAt
   * eligibility, a settled phase, and an UNPROVABLE recovered prompt — null,
   * the recovered label, a collapsed paste placeholder, or a truncated
   * prefix of the attempted bytes. Anything provable that failed identity
   * was genuinely somebody else's turn and is not replayed. The completion
   * event is flagged latencyReported: the settled turn already emitted its
   * public sample once.
   */
  private replaySettledScrapeClosure(
    terminalId: string,
    t: TrackedTerminal,
    pending: PendingDispatch,
    prompt: string
  ): boolean {
    if (this.writesFromFile(terminalId)) return false
    if (t.phase !== 'replied' && t.phase !== 'idle') return false
    if (t.turnStartedAt === 0) return false
    if (t.turnStartedAt < pending.armedAt - IN_FLIGHT_STAMP_SLACK_MS) return false
    if (!promptUnprovable(t.prompt, prompt)) return false
    t.prompt = prompt
    this.pendingDispatch.delete(terminalId)
    this.deliveredPrompt.delete(terminalId)
    const history = this.liveHistory(terminalId)
    const tail = history[history.length - 1]
    this.emit('turn', {
      terminalId,
      durationMs: Math.max(0, (tail?.endedAt ?? Date.now()) - t.turnStartedAt),
      dispatchId: pending.id,
      ...(tail !== undefined ? { turnIndex: tail.index } : {}),
      ...(tail?.uuid !== undefined ? { turnUuid: tail.uuid } : {}),
      latencyReported: true
    } satisfies CompletedTurn)
    return true
  }

  /**
   * Is there an OBSERVED turn here whose finality has not been observed yet
   * (v5 A4)? Attached, the live scrape phase answers; detached, the answer is
   * the persisted fact minted at turn open (or at confirmed delivery) and
   * cleared only by finality — replaceHistory landing a final tail,
   * completeFromHistory, the scrape watching the turn settle — or by
   * interruption/removal. This is a FACT probe, not a status guess: the
   * conductor wires it into holdOpen so a switched-away turn inside a long
   * silent tool call cannot drain its watch just because the status feed
   * went absent.
   */
  hasOpenTurnFact(terminalId: string): boolean {
    const t = this.tracked.get(terminalId)
    if (t) return t.phase === 'thinking' || t.phase === 'waiting'
    return this.openTurnFacts.has(terminalId)
  }

  /** Consume the delivered-prompt fact if a fresh one is waiting. */
  private takeDeliveredPrompt(terminalId: string): string | null {
    const fact = this.deliveredPrompt.get(terminalId)
    if (fact === undefined) return null
    this.deliveredPrompt.delete(terminalId)
    return Date.now() - fact.at <= DELIVERED_PROMPT_WINDOW_MS ? fact.prompt : null
  }

  /**
   * File-observer dispatch closure (v5 A2): for a FILE-BACKED terminal the
   * durable history the session-file reconcile maintains is the only witness
   * that counts, so this is the ONE closer for its dispatches — the scrape,
   * even when a live PTY exists, only reports latency (emitCompletedTurn
   * stands down from the stamp). One authority, one closer: two closers
   * racing was how a dispatch got billed against a history tail the
   * reconcile had not written yet.
   *
   * Called by the sync on quiet polls. Closing takes ALL of:
   * - file authority (`writesFromFile`) — closure must read the durable row
   *   it bills against; a scrape-only terminal has no such row and its own
   *   path closes it;
   * - a record with a reply AND `final === true` — finality, not quiet,
   *   is the evidence: an assistant text block followed by a tool call looks
   *   exactly like a finished reply until the tool result lands, and the
   *   parser stamps `final` only on positive end-of-turn evidence (absent
   *   means "maybe still running", which for billing-grade closure means NO);
   * - the armedAt bound — a turn that opened before the dispatch armed
   *   (slack-adjusted for the two clocks involved) is somebody else's
   *   exchange;
   * - FULL prompt identity — timestamp order is eligibility, the prompt is
   *   proof, and the proof is the whole normalized prompt, never a prefix.
   *
   * Scans every record inside the armed window OLDEST-first, not just
   * `history.at(-1)` (Sol r2 P0, tail overtake; direction per Sol r3 P0-2):
   * a new user prompt arriving between growth and the quiet poll appends a
   * fresh non-final tail, and the dispatched turn's finalized record then
   * sits one row back — where a tail-only closer would never look again.
   * OLDEST-first because the dispatch was delivered FIRST: with producers
   * serialized an identical later human turn should not exist, but if one
   * ever does, the earlier record is the dispatch's own delivery and the
   * later one must not be consumed in its place.
   *
   * A final record with an EMPTY reply still closes (Sol r3 P1-8): a
   * tool/artifact-only turn carries every ownership and finality proof the
   * closure needs, and the dispatch record's hasReply semantics say honestly
   * that no text came back. And the record's parser-native `outcome` rides
   * the event (Sol r3 P1-7) — absent means 'done' until the parser lane
   * lands it — so a natively aborted/errored turn closes the dispatch as a
   * failure instead of stranding it for the sweep.
   */
  completeFromHistory(terminalId: string): void {
    const pending = this.pendingDispatch.get(terminalId)
    if (pending === undefined || !this.writesFromFile(terminalId)) return
    const records = this.histories.get(terminalId)
    if (!records) return
    const cutoff = pending.armedAt - DISPATCH_ARM_SLACK_MS
    // Records are time-ordered: walk back to the armed window's first row,
    // then scan forward so the OLDEST eligible match wins.
    let start = records.length
    while (start > 0 && records[start - 1].endedAt >= cutoff) start -= 1
    for (let i = start; i < records.length; i += 1) {
      const candidate = records[i]
      if (candidate.final !== true) continue
      if (!answersDispatch(candidate, pending.prompt, cutoff)) continue
      this.pendingDispatch.delete(terminalId)
      this.deliveredPrompt.delete(terminalId)
      // Finality observed: the A4 open-turn fact this exchange minted ends.
      const openedAt = this.openTurnFacts.get(terminalId)
      if (openedAt !== undefined && openedAt <= candidate.endedAt + DISPATCH_ARM_SLACK_MS) {
        this.openTurnFacts.delete(terminalId)
      }
      // One public completion per exchange: if the scrape already emitted
      // THIS exchange's latency (matched by record identity — uuid when
      // reconciled, else prompt + queue order; an intervening owner turn
      // keeps its own outstanding entry), this event closes the dispatch but
      // must not mint a second sample.
      const latencyReported = this.consumeScrapeEmitted(terminalId, candidate)
      // Parser-native terminal outcome; absent = done (records written
      // before the parser lane landed the field, or a parser without one).
      const outcome = candidate.outcome
      this.emit('turn', {
        terminalId,
        durationMs: Math.max(0, candidate.endedAt - candidate.startedAt),
        dispatchId: pending.id,
        turnIndex: candidate.index,
        ...(candidate.uuid !== undefined ? { turnUuid: candidate.uuid } : {}),
        ...(latencyReported ? { latencyReported: true } : {}),
        ...(outcome !== undefined ? { outcome } : {})
      } satisfies CompletedTurn)
      return
    }
  }

  /**
   * The durable FINAL record answering (prompt, armedAt), or null. The
   * conductor wires this behind the dispatch sweep's hasFinalAnswer dep
   * (Sol r3 P0-6; payload per Sol r4 P0-3): the sweep commits the returned
   * record's OWN outcome and identity through the normal completion path
   * instead of converting proven finality into a timeout interruption. Same
   * eligibility window, same exact-bytes identity, and the same OLDEST-first
   * scan as completeFromHistory — this is a read-only probe of the identical
   * evidence, consuming nothing.
   */
  hasFinalAnswer(terminalId: string, prompt: string, armedAt: number): FinalTurnAnswer | null {
    const records = this.liveHistory(terminalId)
    const cutoff = armedAt - DISPATCH_ARM_SLACK_MS
    let start = records.length
    while (start > 0 && records[start - 1].endedAt >= cutoff) start -= 1
    for (let i = start; i < records.length; i += 1) {
      const candidate = records[i]
      if (candidate.final !== true) continue
      if (!answersDispatch(candidate, prompt, cutoff)) continue
      return {
        turnIndex: candidate.index,
        ...(candidate.uuid !== undefined ? { uuid: candidate.uuid } : {}),
        ...(candidate.outcome !== undefined ? { outcome: candidate.outcome } : {}),
        ...(candidate.reply.length > 0 ? { reply: candidate.reply } : {})
      }
    }
    return null
  }

  /**
   * Is the turn answering (prompt, armedAt) open and still moving? Its last
   * line is under OWN_TURN_QUIET_MS old, or `waits` says the agent holds a
   * running subagent or monitor and it is under OWN_TURN_WAITS_MS. Asked of THIS brief's own turn, never of the
   * agent's newest: a brief that never landed is not kept alive by other work.
   */
  ownTurnMoving(terminalId: string, prompt: string, armedAt: number, waits: () => boolean): boolean {
    const cutoff = armedAt - DISPATCH_ARM_SLACK_MS
    const own = this.liveHistory(terminalId).findLast((record) => answersDispatch(record, prompt, cutoff))
    if (own === undefined || own.final === true) return false
    const quiet = Date.now() - own.endedAt
    return quiet < OWN_TURN_QUIET_MS || (quiet < OWN_TURN_WAITS_MS && waits())
  }

  /**
   * Match (and expire) a scrape-emitted latency observation against the
   * durable record that closes a dispatch (Sol r4 P1). Identity, in order of
   * strength: the record uuid a reconcile stamped onto the observation, else
   * the observation's prompt — consumed in QUEUE ORDER, first identifying
   * entry wins. Never a timestamp window: a nearby owner turn's observation
   * has a different prompt/uuid and keeps its own entry. `at` serves only as
   * the TTL clock and a not-older-than-the-record eligibility floor.
   */
  private consumeScrapeEmitted(terminalId: string, record: TurnRecord): boolean {
    const queue = this.scrapeEmitted.get(terminalId)
    if (queue === undefined) return false
    const floor = Date.now() - SCRAPE_EMIT_TTL_MS
    const live = queue.filter((o) => o.observedAt >= floor)
    const index = live.findIndex((o) =>
      o.uuid !== undefined && record.uuid !== undefined
        ? o.uuid === record.uuid
        : observationAnswers(o.prompt, record.prompt) &&
          record.startedAt >= o.startedAt - DISPATCH_ARM_SLACK_MS
    )
    const kept = index === -1 ? live : live.filter((_, i) => i !== index)
    if (kept.length === 0) this.scrapeEmitted.delete(terminalId)
    else this.scrapeEmitted.set(terminalId, kept)
    return index !== -1
  }

  /**
   * Record a scrape-emitted exchange observation, expiring stale entries.
   * Retention runs on OBSERVATION time, never the turn's start (Sol r5 P1):
   * the sample of a turn that ran longer than the TTL must still dedupe its
   * own file closure.
   */
  private noteScrapeEmitted(terminalId: string, startedAt: number, prompt: string | null): void {
    const now = Date.now()
    const floor = now - SCRAPE_EMIT_TTL_MS
    const kept = (this.scrapeEmitted.get(terminalId) ?? []).filter((o) => o.observedAt >= floor)
    this.scrapeEmitted.set(terminalId, [...kept, { startedAt, observedAt: now, prompt }])
  }

  /**
   * Bind outstanding scrape observations to the durable records a reconcile
   * just landed (Sol r4 P1): walk both in order, stamping each unmatched
   * observation with the uuid of the first eligible record whose prompt it
   * identifies. From then on the observation is consumed BY UUID — precise
   * even when two exchanges carry identical prompts. Bounded by the (small,
   * TTL-capped) observation queue, not by history length: the record scan
   * advances a cursor and never restarts.
   */
  private reconcileScrapeObservations(terminalId: string, records: TurnRecord[]): void {
    const queue = this.scrapeEmitted.get(terminalId)
    if (queue === undefined || queue.length === 0) return
    let cursor = 0
    const stamped = queue.map((observation) => {
      if (observation.uuid !== undefined) {
        for (let i = cursor; i < records.length; i += 1) {
          if (records[i].uuid === observation.uuid) {
            cursor = i + 1
            break
          }
        }
        return observation
      }
      for (let i = cursor; i < records.length; i += 1) {
        const record = records[i]
        if (record.uuid === undefined) continue
        if (record.startedAt < observation.startedAt - DISPATCH_ARM_SLACK_MS) continue
        if (!observationAnswers(observation.prompt, record.prompt)) continue
        cursor = i + 1
        return { ...observation, uuid: record.uuid }
      }
      return observation
    })
    this.scrapeEmitted.set(terminalId, stamped)
  }

  /**
   * Announce a finished exchange (the latency sample rides this for every
   * terminal), consuming the pending-dispatch stamp ONLY where the scrape is
   * the closing authority — a scrape-only terminal. A file-backed terminal's
   * stamp belongs to completeFromHistory: consuming it here, at
   * screen-settled time, let the correlation close against a history tail
   * the reconcile had not written yet. Where the scrape does own closure it
   * demands the same two proofs as the file path: the turn opened after the
   * dispatch armed (a human turn already in flight when the dispatch arrived
   * is somebody else's exchange) and the live turn's prompt matches the
   * dispatched one.
   */
  private emitCompletedTurn(
    terminalId: string,
    durationMs: number,
    startedAt: number,
    prompt: string | null,
    turnIndex?: number
  ): void {
    const pending = this.writesFromFile(terminalId)
      ? undefined
      : this.pendingDispatch.get(terminalId)
    // FULL prompt identity, like the file closer — and thanks to the
    // delivered-prompt fact (noteDispatchDelivered) the live prompt compared
    // here is the exact delivered text whenever the tracker holds one, not a
    // screen echo the TUI may have collapsed or truncated.
    const owns =
      pending !== undefined &&
      startedAt >= pending.armedAt &&
      prompt !== null &&
      promptAnswersDispatch(prompt, pending.prompt)
    if (owns) {
      this.pendingDispatch.delete(terminalId)
      this.deliveredPrompt.delete(terminalId)
    }
    this.emit('turn', {
      terminalId,
      durationMs,
      ...(turnIndex !== undefined ? { turnIndex } : {}),
      ...(owns ? { dispatchId: pending.id } : {})
    } satisfies CompletedTurn)
  }

  /** A watched file not proven yet, inside its grace: the scrape is live-only. */
  private awaitsFile(terminalId: string): boolean {
    const since = this.awaitingFile.get(terminalId)
    return since !== undefined && Date.now() - since < AWAIT_FILE_GRACE_MS
  }

  /** True when the session file owns this terminal's durable history. */
  private writesFromFile(terminalId: string): boolean {
    return this.fileBacked.has(terminalId)
  }

  /**
   * Persist a SCRAPE-OWNED history, and refuse to persist any other kind (T4).
   *
   * The one guard that makes turn-store.ts a reader. A file-backed card's
   * history is derived from its transcript by the stream, so writing a second
   * copy of it here is what the whole phase removes; a scrape card has no
   * transcript and this is the only record it will ever have.
   *
   * Never throws and never reports: losing a scrape line must cost the line,
   * not the turn that produced it (scrape-history.ts logs the failure).
   */
  private persistScrape(terminalId: string, records: readonly TurnRecord[]): void {
    if (this.writesFromFile(terminalId) || this.awaitsFile(terminalId)) return
    this.scrapeHistory?.save(terminalId, records)
  }

  /**
   * Attach a mark to the checkpoint a record IS — the durable home of a Sous
   * title and an acknowledge-on-view marker since T4.
   *
   * Keyed by the identity the STREAM assigns (mark-migration.migrationIdentityOf
   * — the record's uuid, or the derived prompt digest), which is the same key
   * the migration used, so a title written today and a title carried across
   * from the old store land on the same row.
   */
  private mark(terminalId: string, record: TurnRecord, patch: Omit<MarkPatch, 'identity'>): void {
    if (this.onMark === null) return
    try {
      this.onMark(terminalId, { identity: migrationIdentityOf(record), ...patch })
    } catch (error) {
      console.error(`[turns] mark write for ${terminalId} failed:`, error)
    }
  }

  /** Forget a removed terminal's turns (node deletion, not detach). */
  clearHistory(terminalId: string): void {
    this.histories.delete(terminalId)
    this.owedRest.delete(terminalId)
    this.snapshots.delete(terminalId)
    this.store?.remove(terminalId)
    this.scrapeHistory?.forget(terminalId)
    this.fileBacked.delete(terminalId)
    this.awaitingFile.delete(terminalId)
    this.deliveredPrompt.delete(terminalId)
    this.scrapeEmitted.delete(terminalId)
    this.openTurnFacts.delete(terminalId)
    this.ownerSent.delete(terminalId)
    // A recycled id must not inherit the old records' backfill cooldowns.
    for (const key of [...this.backfillAttempt.keys()]) {
      if (key.startsWith(`${terminalId}:`)) this.backfillAttempt.delete(key)
    }
    for (const key of [...this.backfillFailures.keys()]) {
      if (key.startsWith(`${terminalId}:`)) this.backfillFailures.delete(key)
    }
  }

  /**
   * Write out pending history saves now (app quit).
   *
   * A NO-OP SINCE T4, and kept as one rather than deleted: nothing is
   * buffered any more. The old store debounced every save by 300ms, so quit,
   * the fatal-handler flush and the before-quit drain all had to reach in and
   * land them; scrape-history.ts writes synchronously on the turn that
   * produced the record, so there is never anything outstanding to flush.
   * The method stays because "flush before you die" is a habit worth keeping
   * a home for, and because removing it would make three exit paths read as
   * if they had forgotten something.
   */
  flushHistories(): void {
    // Intentionally empty — see above.
  }

  track(session: PtySession, agent: boolean): void {
    if (this.tracked.has(session.terminalId)) return
    const t: TrackedTerminal = {
      session,
      agent,
      phase: 'idle',
      promptBuffer: '',
      inPaste: false,
      heldInput: '',
      heldAt: 0,
      answeredAt: 0,
      menuShown: false,
      lastChoice: null,
      boxRead: null,
      boxReading: false,
      boxReads: 0,
      boxReadAt: 0,
      boxGen: 0,
      boxReadRev: 0,
      boxRetry: null,
      menuLeaving: null,
      waitSeq: 0,
      lastSubmitAt: 0,
      sawInputThisTurn: false,
      healedOver: null,
      startStatus: null,
      lastHealScanAt: 0,
      // A mark that predates this attachment (set, then the view detached
      // and re-tracked) means the REAL box holds owner bytes this fresh
      // model never watched: nothing modelled here can prove it empty until
      // an observed submit consumes it (Sol r9 P0-1/P0-2). This includes a
      // mark ADOPTED from the durable WAL (Sol r10 P0-1) — bytes a PREVIOUS
      // process watched enter a pane that outlived it; isOwnerEditing
      // performs that first-sight adoption on a provenance-wired lease.
      unprovenBox: this.lease.isOwnerEditing(session.terminalId),
      prompt: null,
      snapshot: '',
      outputRev: 0,
      activityCache: null,
      turnStartLine: null,
      anchorAsk: 0,
      reply: null,
      replyStartedAt: 0,
      title: null,
      titleGen: 0,
      titleThrewGen: null,
      titleAsked: null,
      turnStartedAt: 0,
      pushTimer: null,
      pollTimer: null,
      titleTimer: null,
      onInput: (data, source) => this.handleInput(session.terminalId, data, source),
      onData: (data) => this.handleData(session.terminalId, data),
      onParsed: () => this.handleParsed(session.terminalId),
      // A resize rewraps the mirror and re-emits as 'replay', deliberately NOT
      // 'data' (pty.resize: a synthetic repaint on 'data' would read as agent
      // activity and mint phantom checkpoints). The derived cache still has to
      // hear it — the buffer genuinely changed. This ONLY bumps the revision;
      // it runs none of handleData's phase logic, so the reason 'replay' is
      // kept off 'data' is preserved.
      onReplay: () => {
        const t = this.tracked.get(session.terminalId)
        if (t) t.outputRev += 1
      },
      onExit: () => this.handleExit(session.terminalId)
    }
    // Restore the last exchange across restarts and workspace switches:
    // cards render ask+reply from tracker state, which would otherwise come
    // back blank-idle even though history survived on disk. An unread last
    // turn returns as 'replied' (TURN COMPLETE) — a restart must not count
    // as acknowledgement; one its file has not closed rests instead (restOf).
    // A mid-turn agent self-heals to 'thinking' from its live spinner output
    // moments later.
    if (agent) {
      const history = this.liveHistory(session.terminalId)
      const last = history[history.length - 1]
      if (last) {
        t.prompt = last.prompt
        t.reply = last.reply
        t.title = last.title ?? null
        t.phase = this.restOf(session.terminalId, last)
      }
    }
    session.on('input', t.onInput)
    session.on('data', t.onData)
    session.on('parsed', t.onParsed)
    session.on('replay', t.onReplay)
    session.on('exit', t.onExit)
    this.tracked.set(session.terminalId, t)
    this.paneLines.delete(session.terminalId)
    // herdr may have reported the question before this mirror existed.
    if (this.backendPhase.get(session.terminalId)?.phase === 'waiting') this.healBlocked(t)
  }

  /**
   * On process exit, broadcast a final idle activity so cards don't freeze
   * mid-'thinking' — without touching the (possibly disposed) screen buffer.
   */
  private handleExit(terminalId: string): void {
    const t = this.tracked.get(terminalId)
    if (t) {
      this.emit('activity', {
        terminalId,
        agent: t.agent,
        phase: 'idle',
        prompt: t.prompt,
        pendingInput: null,
        lines: ['— process exited —'],
        reply: t.reply,
        glance: null,
        title: t.title,
        turnCount: this.historyCount(terminalId),
        turnStartedAt: null,
        turnStartLine: null,
        scrollRow: null,
        scrollBase: null,
        tailLines: null,
        dispatchId: null,
        updatedAt: Date.now()
      } satisfies TerminalActivity)
    }
    // The process is gone: no turn can be in flight behind it, so the A4
    // fact (and any waiting delivered prompt) ends here rather than holding
    // a watch open for an agent that no longer exists.
    this.openTurnFacts.delete(terminalId)
    this.deliveredPrompt.delete(terminalId)
    this.untrack(terminalId)
  }

  untrack(terminalId: string): void {
    const t = this.tracked.get(terminalId)
    if (!t) return
    if (t.pushTimer) clearTimeout(t.pushTimer)
    if (t.pollTimer) clearInterval(t.pollTimer)
    if (t.titleTimer) clearTimeout(t.titleTimer)
    t.session.removeListener('input', t.onInput)
    t.session.removeListener('data', t.onData)
    t.session.removeListener('parsed', t.onParsed)
    t.session.removeListener('replay', t.onReplay)
    t.session.removeListener('exit', t.onExit)
    this.tracked.delete(terminalId)
  }

  /**
   * A terminal's turn phase, without building its activity.
   *
   * list() maps activityOf over EVERY tracked terminal, and activityOf walks
   * the whole xterm buffer. Anything that only wants a phase must not go
   * through it: reading one scalar by constructing N full activities is how a
   * cheap question becomes O(terminals x scrollback).
   */
  /**
   * Forget what was typed in this pane and never submitted. A hidden prompt is
   * opening: keys from here on are sealed, so no Enter would ever come to clear
   * the buffer, and whatever was typed ahead of the seal would stay on the card.
   */
  dropDraft(terminalId: string): void {
    const t = this.tracked.get(terminalId)
    if (!t) return
    t.promptBuffer = ''
    t.unsent = false
    t.inPaste = false
    t.heldInput = ''
    this.lease.clearOwnerEditing(terminalId)
    this.schedulePush(terminalId)
  }

  phaseOf(terminalId: string): TurnPhase | undefined {
    // TRACKED ONLY, deliberately. hasLiveWork reads this, and its working set
    // is exactly what the backend hint emits — answering from a guess pins
    // every workspace holding a herdr-working agent and inFlightWork never
    // falls to zero, which is the leaked-flag failure a revert already paid
    // for once. Cards get the hint through list(); the drain must not.
    return this.tracked.get(terminalId)?.phase
  }

  /** When the turn on this terminal's screen began, by the tracker's clock; 0 with none. */
  turnBegan(terminalId: string): number {
    return this.tracked.get(terminalId)?.turnStartedAt ?? 0
  }

  /** The multiplexer's guess for a mirrorless terminal, asked for by name. */
  backendPhaseFor(terminalId: string): TurnPhase | undefined {
    return this.tracked.has(terminalId) ? undefined : this.backendPhase.get(terminalId)?.phase
  }

  /**
   * What the multiplexer says a MIRRORLESS terminal is doing. Null forgets it
   * (the pane went idle, or away). A tracked terminal's own phase always
   * wins, so this can never contradict a live screen — see backendPhase.
   */
  observeBackendPhase(terminalId: string, phase: TurnPhase | null, agent = true): void {
    const current = this.backendPhase.get(terminalId)
    if (phase === null) {
      if (current === undefined) return
      this.backendPhase.delete(terminalId)
      // Resting, not blank: an unread reply must survive a herdr idle tick —
      // seen() promises no TTL on the unread mark, and demoting to a flat
      // 'idle' here would expire it from the outside.
      if (!this.tracked.has(terminalId)) {
        this.announce(this.backendActivity(terminalId, this.restingPhase(terminalId), current.agent))
      }
      return
    }
    // BOTH fields: a phase that holds while agent-ness was written wrongly
    // (a spawn racing the store add) would latch a shell into an agent card.
    if (current?.phase === phase && current.agent === agent) return
    this.backendPhase.set(terminalId, { phase, agent, at: current?.phase === phase ? current.at : Date.now(), choice: current?.phase === phase ? current.choice : null })
    // A tracked terminal reports its own truth; announcing this one would
    // race the real screen for the same card. The one thing its screen cannot
    // report is a question that was already up when it attached.
    const t = this.tracked.get(terminalId)
    if (!t) {
      this.announce(this.backendActivity(terminalId, phase, agent))
    } else if (phase === 'waiting') {
      this.healBlocked(t)
    }
  }

  /**
   * The menu a waiting pane shows, read by the caller (index.ts, as herdr says
   * blocked): a mirrorless card has no screen of its own to read it from.
   */
  observeBackendChoice(terminalId: string, choice: WaitChoice | null): void {
    const current = this.backendPhase.get(terminalId)
    if (current?.phase !== 'waiting') return
    // The whole of it: a cursor or an answer on the Review tab is news too.
    if (JSON.stringify(current.choice ?? null) === JSON.stringify(choice)) return
    this.backendPhase.set(terminalId, { ...current, choice })
    if (!this.tracked.has(terminalId)) this.announce(this.backendActivity(terminalId, 'waiting', current.agent))
    else this.schedulePush(terminalId)
  }

  /**
   * herdr's `blocked` over a turn the agent's own file has closed, with no menu or question on
   * the screen, is a stale word (owner 12-22: an agent that asked one question in its turn came
   * back NEEDS YOU the second the turn ended, and the owner's next message was then taken as a
   * menu answer). herdr's detector stands down while the hooks hold the pane, so at the turn's
   * release it can fall back on the question it last saw. A question still open never leaves a
   * final record: its turn has no closing reply on file. The closing reply's own lines are no
   * question either.
   */
  private blockedIsStale(t: TrackedTerminal): boolean {
    const id = t.session.terminalId
    if (!t.agent || !this.fileBacked.has(id)) return false
    const tail = this.histories.get(id)?.at(-1)
    if (tail === undefined || tail.final !== true || tail.endedAt < t.turnStartedAt) return false
    const screen = t.session.viewportText()
    return !detectLiveWork(screen) && !menuUpOnScreen(screen) && !detectAttention(cleanTurnLines(screen), tail.reply)
  }

  /**
   * A tracked agent at rest whose multiplexer says it is blocked on the human.
   *
   * The screen alone never finds this: "waiting" is decided by poll(), which
   * only runs inside a turn the tracker saw open, and a question that was
   * already up when the mirror attached (a card opened on it, a restart, a
   * workspace switch) prints nothing until someone answers. herdr's blocked
   * rules read the approval or question box itself, so a POSITIVE blocked is
   * trusted here the way poll() trusts it: open the missed turn (self-heal,
   * as a live spinner would) and hold it waiting. Output resumes 'thinking'
   * through handleData, and quiescence ends it as ever.
   */
  private healBlocked(t: TrackedTerminal): void {
    if (!t.agent || (t.phase !== 'idle' && t.phase !== 'replied')) return
    if (this.blockedIsStale(t)) return
    this.resumeThinking(t)
    this.raiseWait(t)
  }

  /**
   * Emit without letting a listener's throw escape. This one is reached from
   * a setInterval body that also runs the checkpoint oracle, and the chain
   * ends at webContents.send — which throws on a torn-down window during
   * quit. herdr-agent-status guards its own emit for exactly this reason.
   */
  private announce(activity: TerminalActivity): void {
    try {
      this.emit('activity', activity)
    } catch (error) {
      console.error('[turns] backend-phase listener failed:', error)
    }
  }

  /**
   * What a pane with no mirror shows now, for a card with no record of its own
   * (pane-follow.ts). A tracked terminal reports its own truth, and this must
   * not race it.
   */
  observePane(terminalId: string, text: string, agent: boolean): void {
    if (this.tracked.has(terminalId)) return
    const lines = tailLines(cleanTurnLines(text), SUMMARY_TAIL)
    const raw = text
      .split('\n')
      .map((line) => line.replace(/\s+$/g, ''))
      .slice(-(SUMMARY_TAIL + GLANCE_TAIL))
      .join('\n')
    const known = this.paneLines.get(terminalId)
    // The elapsed counter on the spinner line moves every second, and the
    // clean lines above strip that chrome — so it is the raw tail that says
    // whether there is anything new to announce.
    if (known && known.raw === raw) return
    this.paneLines.set(terminalId, { lines, raw, glance: agent ? paneGlance(raw, known?.glance ?? null) : null, agent, at: Date.now() })
    this.announce(this.paneActivity(terminalId))
  }

  /**
   * Live agents in the open workspace that nothing is mirroring right now —
   * a restart or a workspace switch drops every mirror, and the backend still
   * knows these are working. The pane follower reads their panes so the chat
   * keeps a thinking line and a tool line to show (pane-follow.ts).
   */
  runningWithoutMirror(): string[] {
    const out: string[] = []
    for (const [terminalId, report] of this.backendPhase) {
      if (!report.agent || this.tracked.has(terminalId)) continue
      if (report.phase === 'thinking' || report.phase === 'waiting') out.push(terminalId)
    }
    return out
  }

  /** The pane ended, or a mirror took over. */
  forgetPane(terminalId: string): void {
    this.paneLines.delete(terminalId)
  }

  private paneActivity(terminalId: string): TerminalActivity {
    const read = this.paneLines.get(terminalId)
    const backend = this.backendPhase.get(terminalId)
    const base = this.backendActivity(terminalId, backend?.phase ?? this.restingPhase(terminalId), backend?.agent ?? read?.agent ?? false)
    return read ? { ...base, paneRead: true, lines: read.lines, glance: read.glance, updatedAt: read.at } : base
  }

  /** What a mirrorless terminal rests at: unread reply, else idle. */
  private restingPhase(terminalId: string): TurnPhase {
    return this.restOf(terminalId, this.liveHistory(terminalId).at(-1))
  }

  /**
   * The agent's own file has not closed its last turn. Only a file-backed
   * record can say so: a scrape record is minted when its turn ended and
   * carries no `final`. Reads the loaded history alone, because the gate asks
   * this of every terminal on every sweep and liveHistory would hydrate a ledger
   * for each. Open is not running: Claude marks no interrupted turn, which is
   * why the pane decides that (backend-phase-gate.ts).
   */
  turnOpen(terminalId: string): boolean {
    if (!this.fileBacked.has(terminalId)) return false
    const last = this.histories.get(terminalId)?.at(-1)
    return last !== undefined && last.final !== true
  }

  /**
   * What a terminal rests at on this record. An unread turn is a reply only
   * once it has ended (owner, 2026-11-05: after a restart a running agent read
   * DONE, its open turn taken for an unread reply). An open turn rests, and the
   * reply it may yet be is owed: herdr can fall quiet before the file is read,
   * so afterCommit lands it with the finality.
   */
  private restOf(terminalId: string, last: TurnRecord | undefined): TurnPhase {
    if (!last || last.seenAt !== undefined) return 'idle'
    if (!this.turnOpen(terminalId)) return 'replied'
    this.owedRest.add(terminalId)
    return 'idle'
  }

  /**
   * THE FILE'S WORDS FOR A TURN THE SCREEN ENDED FIRST (owner, 2026-12-04): a
   * turn ends on a quiet screen a moment before the session file (synced every
   * 2 s) closes it, and its reply was then the screen's — "Thought for 4s
   * (ctrl+o to expand)", the rule, the prompt row — on the card's face while
   * CHAT read the file. When the file closes THIS turn (ended at or after it
   * began, as fileClosedTurn reads it), its prompt and reply are the card's.
   * At boot the mirror has observed no turn yet. The first reconcile can
   * replace the restored checkpoint with a newer one from the transcript.
   */
  private takeFiledWords(t: TrackedTerminal, tail: TurnRecord): void {
    if (!t.agent || tail.final !== true || (t.phase !== 'replied' && t.phase !== 'idle')) return
    if (t.turnStartedAt <= 0) {
      t.prompt = tail.prompt
      t.reply = tail.reply
      t.replyStartedAt = tail.startedAt
      t.title = tail.title ?? null
      t.phase = this.restOf(t.session.terminalId, tail)
      return
    }
    if (tail.endedAt < t.turnStartedAt || tail.reply.trim().length === 0) return
    t.reply = tail.reply
    t.prompt = tail.prompt
    t.replyStartedAt = tail.startedAt
  }

  /** A turn rested as open has closed: the card takes the rest it was owed. */
  private settleRest(terminalId: string, last: TurnRecord): void {
    const t = this.tracked.get(terminalId)
    if (t) {
      // A running turn is its own truth, and afterCommit pushes what changes here.
      if (t.phase !== 'idle') return
      t.prompt = last.prompt
      t.reply = last.reply
      t.replyStartedAt = last.startedAt
      t.title = last.title ?? null
      t.phase = this.restOf(terminalId, last)
      return
    }
    // herdr still says working: its own retraction reads the closed turn.
    if (this.backendPhase.has(terminalId)) return
    // A session file means an agent, so nothing here asks.
    this.announce(this.backendActivity(terminalId, this.restOf(terminalId, last), true))
  }

  /**
   * A phase, and honestly nothing else. Every field a live mirror would fill
   * from the screen stays empty rather than being guessed — the card shows
   * WORKING with no invented prompt or reply under it.
   */
  private backendActivity(terminalId: string, phase: TurnPhase, agent: boolean): TerminalActivity {
    return {
      terminalId,
      agent,
      // The marker every consumer that needs a VERIFIED fact filters on.
      mirrorless: true,
      phase,
      prompt: null,
      pendingInput: null,
      lines: [],
      waitChoice: this.backendPhase.get(terminalId)?.choice ?? null,
      reply: null,
      glance: null,
      title: null,
      // This tracker's own count when it holds one; otherwise the store's
      // cached count. historyCount goes through liveHistory, which reads and
      // hydrates a whole ledger — a synchronous reparse per reported agent is
      // not what "costs nothing" means, so a terminal this process has never
      // loaded is answered from the file's cached line count instead.
      //
      // T4, STATED: for a file-backed card that ledger stopped growing at the
      // migration, so a card that is detached AND has never been tracked in
      // this process reports the count it had then. It corrects itself the
      // moment the card is attached (the reconcile fills `histories`). The
      // live number belongs to the stream now; wiring the stream's index
      // length in here is T5's, with the retirement of the old store.
      turnCount: this.histories.get(terminalId)?.length ?? this.store?.count(terminalId) ?? 0,
      turnStartedAt: null,
      turnStartLine: null,
      scrollRow: null,
      scrollBase: null,
      tailLines: null,
      dispatchId: null,
      // WHEN IT WAS OBSERVED, not when it was asked for: list() runs on every
      // board build and roster sort, and minting `now` each time made a
      // six-hour agent read as if it had just started.
      updatedAt: this.backendPhase.get(terminalId)?.at ?? Date.now()
    } satisfies TerminalActivity
  }

  /**
   * Only what a real screen stood behind. `cookrew status` refuses to answer
   * from herdr on purpose, the board ranks a live tail above a detector, and
   * the clipboard/restore guards would rather read a detached agent as
   * not-working than block on one — all of them want this, not list().
   */
  listVerified(): TerminalActivity[] {
    return this.list().filter((a) => a.mirrorless !== true)
  }

  list(): TerminalActivity[] {
    const live = [...this.tracked.keys()]
      .map((id) => this.activityOf(id))
      .filter((a): a is TerminalActivity => a !== null)
    // Mirrorless terminals the backend has an opinion about, appended once
    // each — a tracked terminal is already above and must not appear twice.
    const skeletons = [...new Set([...this.backendPhase.keys(), ...this.paneLines.keys()])]
      .filter((id) => !this.tracked.has(id))
      .map((id) => this.paneActivity(id))
    return [...live, ...skeletons]
  }

  disposeAll(): void {
    this.stopBackfillPump()
    for (const id of [...this.tracked.keys()]) this.untrack(id)
    // Deliberately NOT cleared by untrack: a workspace switch detaches the
    // view while the agent keeps working, and the stamp must survive to meet
    // the turn when the terminal is re-tracked. Only full teardown drops it —
    // the dispatch side (clearDispatch) handles every per-dispatch ending.
    this.pendingDispatch.clear()
    this.deliveredPrompt.clear()
    this.scrapeEmitted.clear()
    this.openTurnFacts.clear()
  }

  private handleInput(terminalId: string, data: string, source?: 'dispatch'): void {
    const t = this.tracked.get(terminalId)
    if (!t) return
    // NO contamination clearing here (Sol r8 P0-2). The r7 rule took one
    // observed Ctrl-U/Ctrl-C byte as the owner's acknowledgment that the box
    // was clean — but a control byte is an observation, never proof: Ctrl-U
    // provably clears ONE line of a multi-line residue, and Ctrl-C doubles
    // as interrupt/quit per harness. The flag now holds until the terminal
    // generation resets (producer-lease.retire — a restarted process with a
    // provably empty box), and every refusal names that requirement.
    if (!VIEW_ONLY_RE.test(data)) {
      t.unsent = false
      this.emit('typed', { terminalId })
    }
    const prevBuffer = t.promptBuffer
    const prevInPaste = t.inPaste
    const prevHeld = this.liveHeld(t)
    const fed = feedPromptBuffer(t.promptBuffer, data, t.inPaste, prevHeld, lineFeedOf(t))
    // A held menu stands in the box's place: a digit answers it and leaves
    // nothing behind, or the agent reads as "composing" and refuses every ask.
    const intoMenu = t.phase === 'waiting' && menuHeldOnScreen(t.session.viewportText())
    t.promptBuffer = intoMenu ? prevBuffer : fed.buffer
    t.inPaste = fed.inPaste
    t.heldInput = fed.held
    t.heldAt = Date.now()
    // THE EDITING RESERVATION (Sol r8 P0-1, proof-gated per r9 P0-2),
    // maintained from the same buffer feed that renders 'typing:' on cards —
    // and synchronously with the write that delivered the bytes
    // (PtySession.write emits 'input' in the same stretch), so there is no
    // window between an owner byte landing in the shared input box and
    // dispatch admission seeing the mark. Owner bytes only: the dispatch
    // fallback's own tagged paste passes through this buffer too and must
    // not read as the owner composing.
    if (source !== 'dispatch') {
      // Keys into a menu edit no box: no reservation to maintain.
      if (!intoMenu) {
        this.maintainOwnerEditing(t, terminalId, data, fed, {
          buffer: prevBuffer,
          inPaste: prevInPaste,
          held: prevHeld
        })
      }
    } else if (
      fed.submitted.length > 0 &&
      fed.buffer.length === 0 &&
      !fed.inPaste &&
      fed.held.length === 0 &&
      !(t.agent && t.phase === 'waiting' && t.prompt !== null)
    ) {
      // A dispatch delivery's OWN observed submit is still only the LOCAL
      // input echo (Sol r11 P0-2) — an enqueue observation, never proof the
      // CR crossed the asynchronous PTY write. clearOwnerEditing now records
      // exactly that: the in-memory model consumed the box (a no-op here —
      // tagged bytes never set the owner mark) and the store opens its
      // re-stamp window, while the DURABLE dispatch-delivery fact and the
      // everyone-blocking residue stand until the transcript (or the settled
      // scrape turn) witnesses the delivered prompt consumed — or the pane
      // provably dies. Menu Enters are excluded as ever: they feed the
      // current turn, not the box.
      this.lease.clearOwnerEditing(terminalId)
    }
    if (!t.agent) return
    if (fed.submitted.length > 0) t.lastSubmitAt = Date.now()
    if (fed.submitted.length > 0 || fed.buffer.trim().length > 0) {
      t.sawInputThisTurn = true
      t.healedOver = null
    }
    // Words sent while a missing menu settles: nothing is left to answer, so
    // they are a prompt of their own, and go the way a prompt goes.
    if (t.menuLeaving !== null && fed.submitted.some((s) => s.length > 0)) this.leaveWait(t)
    if (t.phase === 'waiting' && fed.submitted.length > 0 && t.prompt !== null) {
      // Enter on an approval/question menu answers the SAME real turn — resume
      // thinking with the original prompt and snapshot intact. A PROMPTLESS
      // 'waiting' turn is a self-heal boot phantom (e.g. a fresh Codex whose
      // boot screen tripped attention detection), NOT a menu to answer — the
      // submitted text is the real first prompt, so fall through to startTurn.
      this.leaveWait(t)
      t.lastSubmitAt = 0
      t.answeredAt = Date.now()
      this.push(t)
      return
    }
    const prompt = fed.submitted.filter((s) => s.length > 0).pop()
    if (prompt !== undefined) {
      // BEFORE the owner's turn opens: preempt an armed dispatch (Sol r3
      // P0-2c). The wired interrupt disarms the stamp synchronously, so the
      // turn that opens below is the owner's alone — never a candidate for
      // the dispatch's closure. Menu answers (empty submits) and typing that
      // never submits do not preempt: they feed the CURRENT turn, whichever
      // producer opened it, and produce no competing exchange. The dispatch's
      // own pty-fallback delivery arrives source-tagged and is exempt by that
      // PROVENANCE (Sol r4 P0-1b) — identical owner bytes still preempt.
      // 'preempt-failed' here is the unguarded belt (the PTY guard refuses
      // the bytes upstream when wired): the bytes already reached the child,
      // but the tracker refuses to open an owner turn beside a reservation
      // whose interrupt could not commit — fail-closed, self-heal will
      // re-derive the screen state once the dispatch resolves.
      if (this.preemptOnOwnerSubmit(terminalId, source) === 'preempt-failed') {
        this.schedulePush(terminalId)
        return
      }
      // A picker or a quit is not an exchange: no turn, no working face —
      // and no submit stamp either, or the picker's own drawing (and the
      // transcript repaint when it closes, "⏺ …" / "✻ Churned for 7s") reads
      // as agent output answering a submit and self-heals a turn anyway.
      if (isUiCommand(prompt)) {
        t.lastSubmitAt = 0
        this.schedulePush(terminalId)
        return
      }
      this.startTurn(t, prompt)
      return
    }
    // No submit: the input box content changed (typing, paste) — surface it
    // as pendingInput on the next throttled push.
    this.schedulePush(terminalId)
  }

  /**
   * Is herdr's "blocked" still the screen's truth? Not once the answer's
   * spinner runs, and not just after a menu answer unless a question is
   * still drawn (the answer landed on "Type something", or a second question).
   */
  private blockedOnScreen(t: TrackedTerminal): boolean {
    const screen = t.session.viewportText()
    if (detectLiveWork(screen)) return false
    if (Date.now() - t.answeredAt >= ANSWER_GRACE_MS) return true
    return detectAttention(cleanTurnLines(screen)) || menuUpOnScreen(screen)
  }

  /**
   * An answer went to a menu by its own road (menu-answer.ts), which handleInput
   * never sees. The phase stays: a tick or the next tab keeps the wait, and the
   * screen says when the menu goes.
   */
  noteMenuAnswer(terminalId: string): void {
    const t = this.tracked.get(terminalId)
    if (!t) return
    t.answeredAt = Date.now()
    this.forgetBox(t)
  }

  /** Can the held carry age out? Only a lone ESC over an empty box, no paste open. */
  private agingEsc(t: TrackedTerminal): boolean {
    return t.heldInput === '\x1b' && t.promptBuffer === '' && !t.inPaste
  }

  /** The held carry still pending, minus a lone ESC that aged into a keypress. */
  private liveHeld(t: TrackedTerminal): string {
    if (!this.agingEsc(t)) return t.heldInput
    return Date.now() - t.heldAt > LONE_ESC_PAIR_MS ? '' : t.heldInput
  }

  /**
   * Every reading of the next chunk the guard must honour. The guard runs
   * before the write and handleInput after it, so a lone ESC can age out in
   * between: the guard takes both readings and the stricter verdict.
   */
  private heldReadings(t: TrackedTerminal): string[] {
    return this.agingEsc(t) ? [t.heldInput, ''] : [t.heldInput]
  }

  /**
   * Keep the lease's owner-editing mark true to the REAL input box, not the
   * model's optimism (Sol r9 P0-1/P0-2).
   *
   * MARK on any byte: buffered text (whitespace included — a space is a real
   * byte the eventual submit would carry), an open bracketed paste, or a
   * held split paste marker. No trim: `.trim()` declared whitespace-only
   * boxes clean and admitted dispatches over live owner bytes.
   *
   * CLEAR only on proof:
   * - a positively observed owner submit while tracked — a real Enter
   *   outside a paste hands the TUI the box WHOLESALE, so a submit that
   *   leaves the model empty proves the box empty, and re-anchors the
   *   model's provenance even when watched bytes follow the Enter in the
   *   same chunk. A menu answer (phase 'waiting' with a live prompt) is NOT
   *   that proof: its Enter feeds the menu, and typed box text may survive.
   * - the one proven clear op: the box emptied under fully watched
   *   single-line editing (typed bytes, backspaces, Ctrl-U on the single
   *   line the model watched being typed — that much IS proven byte by
   *   byte). Ctrl-C never qualifies (it doubles as interrupt/quit per
   *   harness), and nothing qualifies while the buffer was multiline,
   *   mid-paste, holding a split marker, or unproven — a Ctrl-U there
   *   provably clears at most ONE line.
   * - terminal retirement (the lease clears it with everything else).
   *
   * Everything else keeps the mark, including every Ctrl-U/Ctrl-C over
   * multiline/unknown state — which also flags the model DIVERGED
   * (unprovenBox): feedPromptBuffer maps those ops to an empty buffer, but
   * the real box may retain earlier lines the model no longer shows.
   *
   * PASTE PROVENANCE IS STICKY (Sol r10 P0-2): a bracketed paste — even a
   * completed SINGLE-LINE one — sets unprovenBox for the rest of the buffer
   * lifetime. The r9 rule only flagged pastes that were open, split, or
   * multiline at a destructive op, so a closed one-line paste was silently
   * promoted to fully watched typed provenance and a later Ctrl-U "proved"
   * empty a box whose TUI may hold the paste as an opaque item. Now nothing
   * short of an observed submit (or retirement) restores proof after any
   * paste marker.
   */
  private maintainOwnerEditing(
    t: TrackedTerminal,
    terminalId: string,
    data: string,
    fed: PromptFeed,
    prev: { buffer: string; inPaste: boolean; held: string }
  ): void {
    // A lone held ESC is a keypress (closing a picker, interrupting), not box
    // content: it marks nothing, same as dirtiesInputBox. If the next chunk
    // completes a paste marker, that chunk opens the paste and marks.
    const heldMarker = fed.held.length > 0 && fed.held !== '\x1b'
    const holdsBytes = fed.buffer.length > 0 || fed.inPaste || heldMarker
    // Destructive edits: Ctrl-U/Ctrl-C and backspace. On a fully watched
    // single line their effect is exact; over anything opaque their
    // per-harness semantics (kill ONE line, interrupt-vs-clear, whether a
    // backspace crosses a soft newline) are not modelled.
    const destructive =
      data.includes('\x15') || data.includes('\x03') || data.includes('\x7f') || data.includes('\b')
    // A lone held ESC is not opaque by itself; what it pairs with is, so the
    // chunk checks read it together with the held carry.
    const seen = prev.held + data
    const chunkOpaque = SOFT_NEWLINE_RE.test(seen) || seen.includes('\x1b[200~')
    const prevHeldMarker = prev.held.length > 0 && prev.held !== '\x1b'
    const prevOpaque =
      t.unprovenBox || prev.buffer.includes('\n') || prev.inPaste || prevHeldMarker
    // The divergence record first, from the PRE-feed state: a destructive op
    // over a box the model cannot fully vouch for leaves model and box
    // disagreeing from here on, whatever the rest of this chunk did. Ctrl-C
    // is worse: over ANY non-empty buffer its effect is unknown per harness
    // (clear, interrupt, or quit), so the model's view of the CONTENT — not
    // just the line count — stops being proof until an observed submit
    // re-anchors it.
    if (destructive && (prevOpaque || chunkOpaque)) t.unprovenBox = true
    if (data.includes('\x03') && (prevOpaque || prev.buffer.length > 0)) t.unprovenBox = true
    // STICKY PASTE PROVENANCE (Sol r10 P0-2): ANY bracketed-paste marker
    // observed in this buffer lifetime makes the box opaque — including a
    // COMPLETED single-line paste, which the destructive checks above only
    // caught while it was still open or multiline. Agent TUIs may hold a
    // paste as an opaque paste ITEM rather than line-edited bytes, so a later
    // Ctrl-U over it provably clears nothing the model can vouch for; the
    // bit therefore survives the paste close and no destructive op ever
    // converts the box back to proven-empty. Only the observed-submit
    // re-anchor below (or retirement) clears it. Split markers count via the
    // held carry: the marker bytes may arrive across chunks.
    const pasteObserved =
      (prev.held + data).includes('\x1b[200~') ||
      (prev.held + data).includes('\x1b[201~') ||
      fed.inPaste ||
      heldMarker
    if (pasteObserved) t.unprovenBox = true
    if (holdsBytes) this.lease.markOwnerEditing(terminalId)
    const menuAnswer =
      t.agent && t.phase === 'waiting' && t.prompt !== null && fed.submitted.length > 0 &&
      // Over a draft the question takes no key: the Enter sent the draft.
      !(menuUpOnScreen(t.session.viewportText()) && !menuHeldOnScreen(t.session.viewportText()))
    if (fed.submitted.length > 0 && !menuAnswer) {
      // The observed-submit proof: the box was consumed wholesale. Bytes that
      // FOLLOWED the Enter in this same chunk re-open the buffer — typed ones
      // are watched from here, but pasted ones stay opaque (r10 P0-2).
      t.unprovenBox = pasteObserved && holdsBytes
      if (!holdsBytes) this.lease.clearOwnerEditing(terminalId)
      // A bare Enter sends whatever is there: the words before it stay the last known.
      const words = fed.submitted.filter((one) => one.trim().length > 0).pop()
      if (words === undefined) return
      const sent = { words, open: endsInBreak(prev.buffer + data) }
      this.ownerSent.set(terminalId, sent)
      if (t.agent) this.emit('owner-sent', { terminalId, sent })
      return
    }
    if (holdsBytes || fed.submitted.length > 0) return
    // The proven single-line erase clears DURABLY (Sol r11 P0-2 keeps it):
    // the bytes died IN the box under fully watched editing, so no
    // downstream witness will ever exist for them — unlike an observed
    // submit, whose bytes travel onward and whose consumption only the
    // transcript can prove.
    if (this.provenCleared(t, data, prev)) this.lease.clearOwnerEditingProven(terminalId)
  }

  /**
   * Did this chunk PROVABLY empty the real box? Only under fully watched
   * single-line editing: the model tracked every byte of this attachment
   * (no divergence, no pre-attachment mark), the buffer never left one line
   * (no '\n', no open/split paste), and the chunk carried none of the
   * unproven ops (Ctrl-C, Shift+Enter, paste markers). Within that fence the
   * model's ops ARE the box's — typed chars, backspaces and a Ctrl-U on the
   * one watched line — so a modelled-empty result is a real empty box: the
   * one proven clear (Sol r9 P0-2).
   */
  private provenCleared(
    t: TrackedTerminal,
    data: string,
    prev: { buffer: string; inPaste: boolean; held: string }
  ): boolean {
    if (t.unprovenBox) return false
    const prevHeldMarker = prev.held.length > 0 && prev.held !== '\x1b'
    if (prev.inPaste || prevHeldMarker || prev.buffer.includes('\n')) return false
    const seen = prev.held + data
    if (seen.includes('\x03')) return false
    if (SOFT_NEWLINE_RE.test(seen)) return false
    if (seen.includes('\x1b[200~') || seen.includes('\x1b[201~')) return false
    return true
  }

  /**
   * The PTY write guard's tracker half (Sol r4 P0-1a), wired by the conductor
   * onto PtySession.beforeOwnerInput and consulted BEFORE proc.write. A pure
   * PEEK: feedPromptBuffer is side-effect-free here — the real state advances
   * only when the delivered bytes come back through handleInput.
   *
   * THREE LAYERS since Sol r7 P0-1/P0-2.
   *
   * (1) While ANY producer holds the lease — a dispatch delivery mid-paste,
   * OR an owner submission mid-flight (a typed ask between its paste and CR,
   * a native ask inside its blocking promptAgent) — every untagged byte is
   * REFUSED. The holder's own bytes travel the tagged paths (writeFromOwner /
   * writeFromDispatch), so anything arriving here is a SECOND producer's, and
   * a second producer's bytes must not enter (or submit) the shared input box
   * while a submission is in flight. This is the conservative r7 rule: owner
   * takeover of a dispatch-HELD window is gone — a ledger interrupt cannot
   * un-send bytes that already crossed the boundary, so the owner waits.
   *
   * (2) A CONTAMINATED buffer (a cancelled delivery's paste stranded in the
   * input box) refuses every submit-capable byte until the terminal is
   * RESTARTED (the generation reset — Sol r8 P0-2; no observed control byte
   * is proof of a clean box). Non-submitting bytes still pass: editing keys
   * are harmless in a box nothing can submit from.
   *
   * (3) While a dispatch is merely ARMED (stamped, not delivering — no lease
   * hold), behavior is unchanged: typing and menu answers pass, and only a
   * new-prompt submission triggers the durable preemption — the one takeover
   * that never crosses the irreversible boundary.
   */
  guardOwnerInput(terminalId: string, data: string): OwnerInputVerdict {
    if (this.lease.holderOf(terminalId) !== null) return 'refused'
    const t = this.tracked.get(terminalId)
    const feeds = t
      ? this.heldReadings(t).map((held) => feedPromptBuffer(t.promptBuffer, data, t.inPaste, held, lineFeedOf(t)))
      : [feedPromptBuffer('', data)]
    if (this.lease.isContaminated(terminalId)) {
      // ANY submit — an empty menu Enter included — sends whatever the box
      // holds, and the box holds a cancelled producer's text.
      return feeds.some((fed) => fed.submitted.length > 0) ? 'refused' : 'allow'
    }
    if (!t || !t.agent) return 'allow'
    if (!this.pendingDispatch.has(terminalId)) return 'allow'
    const words = feeds.some((fed) => fed.submitted.some((s) => s.length > 0))
    const answering = t.phase === 'waiting' && t.prompt !== null && feeds.some((fed) => fed.submitted.length > 0)
    if (answering && !(t.menuLeaving !== null && words)) {
      // A menu answer while a dispatch is armed feeds the CURRENT turn and
      // produces no competing exchange — allowed, as ever. Not words sent
      // while a missing menu settles: those are a new prompt (handleInput).
      return 'allow'
    }
    const submits = feeds.some((fed) => fed.submitted.some((s) => s.length > 0))
    if (!submits) return 'allow'
    return this.preemptOnOwnerSubmit(terminalId, undefined)
  }

  /**
   * The guard for keys answering a menu that menu-answer.ts just saw held up.
   * A TUI draws its menu in the input box's place, so they reach the menu and
   * never the box: a dispatched turn's own residue must not refuse the very
   * Enter it waits for, and they open no turn, so layer 3 has nothing to preempt.
   * Layer 1 stands (a delivery mid-paste), and so does a paste known stranded:
   * the screen may trail the pane by a beat, and no Enter is worth that risk.
   */
  guardMenuKeys(terminalId: string, data: string): OwnerInputVerdict {
    if (this.lease.holderOf(terminalId) !== null) return 'refused'
    return this.lease.hasStrandedPaste(terminalId) && /[\r\n]/.test(data) ? 'refused' : 'allow'
  }

  /**
   * INPUT-BUFFER OWNERSHIP (Sol r8 P0-1, attachment-blind per r9 P0-1): is
   * the owner composing in this terminal's shared input box right now? True
   * while the lease carries the editing reservation handleInput maintains
   * from the same feed that renders 'typing:' on cards (dispatch-tagged
   * bytes never set it), or while an owner submission HOLDS the lease (its
   * paste may be mid-flight toward that same box).
   *
   * The lease mark is consulted REGARDLESS of tracker attachment. Untracked
   * is a statement about the VIEW, not the terminal: a workspace switch
   * detaches the screen while the pane and its input box — owner bytes
   * included — survive. The r8 `tracked.has` short-circuit read "no attached
   * view" as "no composer" and made exactly the detached agents that
   * background dispatch targets dispatchable over live owner text; the mark
   * survives untrack precisely so this answer does too, until an observed
   * reattach+submit or retirement proves the box empty.
   *
   * Wired by the conductor as DispatchDeps.ownerComposing: admission refuses
   * 409 while it is true, and both delivery legs revalidate it immediately
   * before their irreversible submission — half-typed owner text combined
   * with an admitted dispatch would submit a prompt no producer ever asked
   * for.
   */
  ownerComposing(terminalId: string): boolean {
    if (this.lease.isOwnerEditing(terminalId)) return true
    return this.lease.holderOf(terminalId)?.kind === 'owner'
  }

  /** The keys typed here and not sent, as counted; '' with none, or no mirror to count at. */
  draftOf(terminalId: string): string {
    return this.tracked.get(terminalId)?.promptBuffer ?? ''
  }

  /** Are keys typed here, and not sent, counted as still in the box? An untracked pane has no count. */
  hasDraft(terminalId: string): boolean {
    const t = this.tracked.get(terminalId)
    return t !== undefined && (t.promptBuffer.length > 0 || t.inPaste)
  }

  /**
   * Do the owner's last sent words still stand in the box on this screen? ownerComposing
   * takes the Enter it saw written as the box emptied; this asks the screen whether it was.
   */
  ownerWordsLeft(terminalId: string, screen: string): boolean {
    const sent = this.ownerSent.get(terminalId)
    return sent !== undefined && sentWordsInBox(screen, sent)
  }

  /**
   * The words the owner sent never left the box (stuck-send.ts): they are its draft again, on
   * the card and for every guard. An Enter sends them, and an ask waits for it. False when they
   * are not: no mirror of its pane here, or something is counted in that box already.
   */
  takeBackSent(terminalId: string, sent: SentWords): boolean {
    const t = this.tracked.get(terminalId)
    if (!t || t.promptBuffer !== '' || t.inPaste) return false
    t.promptBuffer = sent.words
    t.unsent = true
    // Their line breaks are not known byte for byte: no erase here proves the box empty.
    t.unprovenBox = true
    this.lease.markOwnerEditing(terminalId)
    this.schedulePush(terminalId)
    return true
  }

  /**
   * Name the reason an owner write at this terminal refuses right now, or
   * null when nothing would refuse (Sol r8 P1 — desktop refusals were
   * silent). The PTY guard's verdict is an enum; this is the sentence the
   * conductor surfaces beside it (IPC → renderer toast) so a keystroke
   * vanishing during a held submission window or into a contaminated box is
   * an explained refusal, not a dead key.
   */
  refusalReason(terminalId: string): string | null {
    const holder = this.lease.holderOf(terminalId)
    if (holder?.kind === 'dispatch') return 'a dispatch is being delivered — retry in a moment'
    if (holder?.kind === 'owner') return 'another owner submission is in flight'
    // Residue before contamination: isContaminated covers both (that is how
    // every producer refuses with no new call sites — Sol r11 P0-3), but the
    // sentence should name the fact that actually stands, because the
    // residue clears on the transcript witness without a restart.
    if (this.lease.hasDispatchResidue(terminalId)) return DISPATCH_RESIDUE_REFUSAL
    if (this.lease.isContaminated(terminalId)) return CONTAMINATED_REFUSAL
    return null
  }

  /**
   * The local-producer serializer's trigger (Sol r3 P0-2c, hardened per
   * Sol r4 P0-1): a NEW prompt is being submitted at a terminal carrying an
   * armed dispatch.
   *
   * - Source-tagged dispatch input (the pty-fallback's own delivery) is
   *   exempt by PROVENANCE — byte equality proves nothing about who typed,
   *   so an owner submitting the identical bytes still preempts (P0-1b).
   * - A dispatch whose answer is already SETTLED is exempt: the live turn
   *   must be `replied` with the dispatched prompt (a still-thinking turn is
   *   not an answer — P0-1c), or a durable final row must match. Preemption
   *   serializes producers racing the delivery; a completed exchange is not
   *   being raced, and interrupting it would overwrite a proven outcome with
   *   a weaker one (the P0-3 inversion).
   * - The preemption is SYNCHRONOUS-DURABLE (P0-1d): the wired callback
   *   interrupts and reports whether the terminal row committed. An explicit
   *   false — the intent parked fail-closed with its reservation — refuses
   *   the owner's write; the stamp stays armed and a later submission
   *   retries the preemption once the ledger recovers.
   */
  private preemptOnOwnerSubmit(terminalId: string, source?: 'dispatch'): OwnerInputVerdict {
    const pending = this.pendingDispatch.get(terminalId)
    if (pending === undefined || source === 'dispatch') return 'allow'
    if (pending.preemptFired === true) return 'allow'
    const t = this.tracked.get(terminalId)
    const answeredOnScreen =
      t !== undefined &&
      t.phase === 'replied' &&
      t.prompt === pending.prompt &&
      t.turnStartedAt >= pending.armedAt - IN_FLIGHT_STAMP_SLACK_MS
    if (
      answeredOnScreen ||
      this.hasFinalAnswer(terminalId, pending.prompt, pending.armedAt) !== null
    ) {
      return 'allow'
    }
    if (this.onOwnerPreempt === null) {
      // Unwired (tests, plain trackers): nothing can interrupt, so record
      // that preemption was owed and let the input through — the historical
      // behavior, safe only because production always wires the callback.
      this.pendingDispatch.set(terminalId, { ...pending, preemptFired: true })
      return 'allow'
    }
    const committed = this.onOwnerPreempt(terminalId)
    if (committed === false) return 'preempt-failed'
    // The wiring normally disarms the stamp synchronously (clearDispatch via
    // the interrupt's release); if a callback chose not to, the flag keeps
    // this dispatch from being preempted twice.
    const still = this.pendingDispatch.get(terminalId)
    if (still !== undefined && still.id === pending.id) {
      this.pendingDispatch.set(terminalId, { ...still, preemptFired: true })
    }
    return 'allow'
  }

  /**
   * Where the turn starts in the pane's history, read off the snapshot just
   * taken. A backend that can be asked beside the main thread (herdr) is: its
   * exact reading was a child process waited for at every turn's start, a
   * fifth of a second to a second of everything on a loaded Mac. Until the
   * answer the line is unknown, which every reader takes (no stamp, no
   * scrollLine yet), and an answer that a later turn's ask overtook is dropped.
   */
  private anchorTurn(t: TrackedTerminal): void {
    const snapshot = t.snapshot
    const asked = (t.anchorAsk += 1)
    const soon = t.session.scrollAnchorSoon?.() ?? null
    if (soon === null) {
      // Monotonic tmux anchor when available; the screen-derived count is the
      // non-tmux fallback only (under tmux it saturates at pane rows).
      t.turnStartLine = t.session.scrollAnchor?.() ?? scrollLineOf(snapshot)
      return
    }
    t.turnStartLine = null
    void soon
      .then(
        (line) => line,
        () => null
      )
      .then((line) => {
        if (t.anchorAsk === asked) t.turnStartLine = line ?? scrollLineOf(snapshot)
      })
  }

  private startTurn(t: TrackedTerminal, prompt: string): void {
    const startedAt = Date.now()
    this.acknowledgePreviousRound(t, prompt, startedAt)
    t.snapshot = t.session.fullText()
    t.outputRev += 1
    this.anchorTurn(t)
    t.startStatus = lastStatusLine(t.session.viewportText())?.text ?? null
    t.phase = 'thinking'
    t.lastSubmitAt = 0
    t.sawInputThisTurn = true
    t.healedOver = null
    t.prompt = prompt
    t.reply = null
    t.title = null
    t.titleGen += 1
    t.turnStartedAt = startedAt
    // A TYPED prompt (this path) is already exact — a delivered-prompt fact
    // still waiting here belongs to no turn now, and left behind it could
    // relabel a later self-heal open. Turn open is an A4 fact.
    this.deliveredPrompt.delete(t.session.terminalId)
    this.openTurnFacts.set(t.session.terminalId, t.turnStartedAt)
    if (!t.pollTimer) {
      t.pollTimer = setInterval(() => this.poll(t), POLL_MS)
    }
    this.scheduleTitle(t, TITLE_FIRST_MS)
    this.push(t)
  }

  private scheduleTitle(t: TrackedTerminal, delay: number): void {
    if (t.titleTimer) clearTimeout(t.titleTimer)
    t.titleTimer = setTimeout(() => {
      t.titleTimer = null
      void this.refreshTitle(t)
    }, delay)
  }

  /**
   * Ask the local model (Sous) what the running turn is doing and surface it
   * as the card title. Best effort: a summarizer returning null (no Ollama,
   * timeout) leaves the title untouched, and a generation bump — a new turn
   * started while the request was in flight — discards the stale result.
   */
  private async refreshTitle(t: TrackedTerminal): Promise<void> {
    if (t.phase !== 'thinking' && t.phase !== 'waiting') return
    const readiness = this.sousReady()
    if (readiness !== 'ready') {
      // Breaker open: keep the cadence, do none of the work, log nothing.
      // Merely busy: both slots taken by other terminals, try again soon.
      this.scheduleTitle(t, readiness === 'busy' ? TITLE_BUSY_RETRY_MS : TITLE_REFRESH_MS)
      return
    }
    const gen = t.titleGen
    const delta = diffOutput(t.snapshot, t.session.fullText())
    const input = { prompt: t.prompt ?? '', tools: parseAgentGlance(delta).tools, lines: cleanTurnLines(delta) }
    // NOTHING NEW, NOTHING ASKED (owner 12-08: ~2,100 local calls in 17 h). A
    // turn that sits still — waiting on a question, quiet between tools — would
    // be titled again every 15 s from the very same text. The cadence stays;
    // the request goes only once the turn has printed something new.
    const asked = `${gen}\n${JSON.stringify(input)}`
    if (t.titleAsked === asked) {
      this.scheduleTitle(t, TITLE_REFRESH_MS)
      return
    }
    let title: string | null = null
    try {
      title = await this.summarize(input)
      // Only an answer counts: a failed ask is tried again on the same text.
      if (title !== null) t.titleAsked = asked
    } catch (error) {
      this.logTitleThrow(t, gen, 'refresh', error)
    } finally {
      // Whatever the summarizer did — answered, refused, or threw a bug of
      // ours back — the cadence continues while this is still the live
      // turn. One throw must not silence titles for the rest of it.
      if (this.isLiveTurn(t, gen)) this.scheduleTitle(t, TITLE_REFRESH_MS)
    }
    if (!this.isLiveTurn(t, gen)) return
    if (title !== null && title !== t.title) {
      t.title = title
      this.push(t)
    }
  }

  /**
   * A summarizer throw is a programming error (the breaker rethrows only
   * those). Logged once per turn and otherwise swallowed here: an unhandled
   * rejection every 15 s per live turn is a stack and an app.rejection
   * event each time, for the same fault.
   */
  private logTitleThrow(t: TrackedTerminal, gen: number, stage: 'refresh' | 'finalize', error: unknown): void {
    if (t.titleThrewGen === gen) return
    t.titleThrewGen = gen
    console.error(`Sous: title ${stage} for ${t.session.terminalId} threw:`, error)
  }

  /** Still the tracked terminal, the same turn, and still running it. */
  private isLiveTurn(t: TrackedTerminal, gen: number): boolean {
    if (this.tracked.get(t.session.terminalId) !== t || t.titleGen !== gen) return false
    return t.phase === 'thinking' || t.phase === 'waiting'
  }

  /**
   * New output while 'waiting' means the human answered (or the agent moved
   * on) — resume 'thinking' so quiescence re-evaluates. Menu redraws flip
   * back and forth harmlessly: quiet + question tail lands on 'waiting'
   * again.
   *
   * Agent output while 'replied'/'idle' is a tracker desync (missed turn
   * start, premature quiescence, tmux reattach mid-turn) — self-heal so a
   * working agent can never stay stuck on a green or idle card.
   */
  /**
   * The screen has caught up with bytes 'data' announced ahead of it (xterm
   * parses later). A menu read in between is the last frame, and a TUI at a
   * menu prints nothing more to correct it: read it again now.
   */
  private handleParsed(terminalId: string): void {
    const t = this.tracked.get(terminalId)
    if (t?.agent && (t.phase === 'idle' || t.phase === 'replied')) {
      // A question the tracker never saw open: a mirror attached to a pane
      // already at it, where a narrow pane leaves herdr reading idle. A TUI at a
      // menu prints nothing more, so this frame is the only chance.
      const screen = t.session.viewportText()
      if (menuAsksOnScreen(screen) && this.menuWaits(screen)) this.healBlocked(t)
      return
    }
    if (t?.phase !== 'waiting') return
    this.noteMenu(t, menuUpOnScreen(t.session.viewportText()))
    t.outputRev += 1
    this.schedulePush(terminalId)
  }

  /** A menu held up for the owner to answer: no turn running, and no picker they opened themselves. */
  private menuWaits(screen: string): boolean {
    return menuUpOnScreen(screen) && !detectLiveWork(screen) && !uiCommandOpen(screen)
  }

  /** What this frame says of the menu: back, or missing since the last one. */
  private noteMenu(t: TrackedTerminal, shown: boolean): void {
    if (shown) {
      t.menuShown = true
      this.stopMenuLeaving(t)
      return
    }
    // The box back on the screen may be another, however alike their ends.
    this.doubtBox(t)
    if (t.menuShown) this.menuMissing(t)
  }

  /**
   * A menu missing from the screen. Not gone yet: the wait and its rows hold
   * while it settles, and only then does the answer count as landed, whatever
   * herdr still says (its blocked is the menu that left, and the grace keeps
   * that from raising the wait a second time).
   */
  private menuMissing(t: TrackedTerminal): void {
    if (t.menuLeaving !== null) return
    t.menuLeaving = setTimeout(() => {
      t.menuLeaving = null
      if (this.tracked.get(t.session.terminalId) !== t || t.phase !== 'waiting') return
      t.outputRev += 1
      if (menuUpOnScreen(t.session.viewportText())) {
        this.schedulePush(t.session.terminalId)
        return
      }
      this.leaveWait(t)
      t.answeredAt = Date.now()
      this.push(t)
    }, MENU_GONE_SETTLE_MS)
  }

  private stopMenuLeaving(t: TrackedTerminal): void {
    if (t.menuLeaving !== null) clearTimeout(t.menuLeaving)
    t.menuLeaving = null
  }

  /** A wait over, and its menu's mark and settle with it. */
  private leaveWait(t: TrackedTerminal): void {
    this.stopMenuLeaving(t)
    t.menuShown = false
    t.phase = 'thinking'
  }

  /** A wait raised, its mark read off the screen: a menu's going ends it, nothing else's does. */
  private raiseWait(t: TrackedTerminal): void {
    // Entering a wait, not re-raising one already up: the count says "a new wait".
    if (t.phase !== 'waiting') t.waitSeq += 1
    t.phase = 'waiting'
    this.forgetBox(t)
    t.menuShown = menuUpOnScreen(t.session.viewportText())
    this.push(t)
  }

  /** The rows a waiting screen shows; the last ones while a missing menu settles. */
  private shownChoice(t: TrackedTerminal): WaitChoice | null {
    if (t.menuLeaving === null) t.lastChoice = this.withWholeBox(t, waitChoiceOfScreen(t.session.viewportText()))
    return t.lastChoice
  }

  /** This wait's box is over: the next one's top is not its top, however alike their ends. */
  private forgetBox(t: TrackedTerminal): void {
    this.doubtBox(t)
    t.boxReads = 0
    t.boxReadAt = 0
    if (t.boxRetry !== null) clearTimeout(t.boxRetry)
    t.boxRetry = null
  }

  /** What was read may not be this box: the card goes back to what the screen shows until it is read again. */
  private doubtBox(t: TrackedTerminal): void {
    t.boxRead = null
    t.boxGen += 1
  }

  /** A box taller than the screen, filled in from the pane once that has been read. */
  private withWholeBox(t: TrackedTerminal, choice: WaitChoice | null): WaitChoice | null {
    if (!choice?.about?.partial) return choice
    const whole = wholeBrief(choice, t.boxRead)
    if (whole.about?.partial) {
      this.readBox(t)
      return whole
    }
    t.boxReads = 0
    if (t.outputRev !== t.boxReadRev) this.recheckBox(t)
    return whole
  }

  /**
   * The pane printed under a box already whole. It may only be a countdown, or
   * it may be a new box with the same end, and the screen cannot tell them
   * apart: only the history can. A quiet pane costs nothing.
   */
  private recheckBox(t: TrackedTerminal): void {
    const early = t.boxReadAt + BOX_RECHECK_MS - Date.now()
    if (early > 0) this.retryBox(t, early)
    else this.readBox(t)
  }

  /** An answer found the card behind the screen: what it shows is read again. */
  refreshBox(terminalId: string): void {
    const t = this.tracked.get(terminalId)
    if (!t) return
    this.forgetBox(t)
    t.outputRev += 1
    this.schedulePush(terminalId)
  }

  /** Comes round again by itself, for a box that prints nothing more. */
  private retryBox(t: TrackedTerminal, afterMs: number): void {
    if (t.boxRetry !== null) return
    const id = t.session.terminalId
    t.boxRetry = setTimeout(() => {
      t.boxRetry = null
      if (this.tracked.get(id) !== t || t.phase !== 'waiting') return
      t.outputRev += 1
      this.schedulePush(id)
    }, afterMs)
    t.boxRetry.unref?.()
  }

  /** Off the push's path: the answer lands on a later one. A TUI's countdown repaints, so it is paced, and failures counted. */
  private readBox(t: TrackedTerminal): void {
    const read = this.paneHistory
    if (!read || t.boxReading || t.boxReads >= BOX_READS) return
    const now = Date.now()
    const early = t.boxReadAt + BOX_READ_GAP_MS - now
    if (early > 0) {
      this.retryBox(t, early)
      return
    }
    const id = t.session.terminalId
    t.boxReading = true
    t.boxReads += 1
    t.boxReadAt = now
    const gen = t.boxGen
    void read(id)
      .then((history) => {
        // Forgotten or doubted meanwhile: this read may be the last box's.
        if (t.boxGen === gen) t.boxRead = history === null ? null : aboutOfScreen(history)
      })
      .catch(() => undefined)
      .finally(() => {
        t.boxReading = false
        if (this.tracked.get(id) !== t || t.phase !== 'waiting') return
        t.outputRev += 1
        t.boxReadRev = t.outputRev
        this.schedulePush(id)
      })
  }

  private handleData(terminalId: string, data: string): void {
    const t = this.tracked.get(terminalId)
    if (!t) return
    // The choke point: every byte of pane output passes here, so this is the
    // one place the derived-activity cache has to be invalidated from.
    t.outputRev += 1
    if (t.phase === 'waiting') {
      // A question box repaints as it is navigated: while it stands on the
      // screen (herdr often reads such a pane as done) or herdr reads it as
      // blocked, and no spinner runs, that is the same question. This frame may
      // be the last one: handleParsed reads the next.
      const screen = t.session.viewportText()
      this.noteMenu(t, menuUpOnScreen(screen))
      const sameQuestion = t.menuShown || agentStatus(t.session.sessionName) === 'blocked'
      if (!sameQuestion || detectLiveWork(data) || detectLiveWork(screen)) this.leaveWait(t)
    } else if (
      t.agent &&
      (t.phase === 'replied' || t.phase === 'idle')
    ) {
      if (this.shouldSelfHeal(t, data)) this.resumeThinking(t)
      else if (this.hostRunsTurn(t)) this.takeUpHostedTurn(t)
    }
    this.schedulePush(terminalId)
  }

  /**
   * Desync signals, in order:
   * - a recent Enter that started nothing, followed by any agent-transcript
   *   output. Words still in the box are not one (owner, 2026-12-09): the
   *   prompt box types its draft onto the agent's line as it is written, the
   *   TUI repaints old "⏺" lines around it, and an idle agent read WORKING
   *   for seconds on every draft. No model turn answers a draft before its
   *   Enter; a turn that really runs shows its spinner, read below, or
   * - a live spinner in the chunk itself — covers reattach cases where this
   *   tracker never saw the prompt at all, or
   * - a live spinner on the RENDERED screen. tmux repaints changed cells
   *   with cursor addressing, so the spinner line almost never arrives
   *   intact in one chunk; the screen is the reliable source. Throttled —
   *   serializing the viewport on every chunk would be wasteful.
   */
  private shouldSelfHeal(t: TrackedTerminal, chunk: string): boolean {
    if (this.submittedLately(t) && detectAgentActivity(chunk)) return true
    if (detectLiveWork(chunk)) return true
    const now = Date.now()
    if (now - t.lastHealScanAt < HEAL_SCAN_MS) return false
    t.lastHealScanAt = now
    return detectLiveWork(t.session.viewportText())
  }

  /**
   * THE AGENT'S OWN FILE HAS CLOSED THIS TURN, and no spinner says another is
   * running: the record that closed it, else null (owner, 2026-12-02: a card
   * said WORKING for 6.7 hours over an agent parked on its subagent).
   *
   * Quiet is how a SCREEN is read as a finished turn, and Claude's agents list
   * never goes quiet: it repaints each running agent's clock every second
   * ("◯ tdd-guide … 5m 25s · ↓ 955.6k tokens"), under a prompt at rest, with
   * herdr reading `done`. The turn stayed open, and a working agent keeps its
   * own word, so "waiting for 1 subagent" never showed.
   *
   * The file's end is this turn's only when it was written after the turn
   * opened: until the new prompt is on file, the tail is the exchange before
   * it. A spinner on the screen is a turn running whatever the file last
   * said: a turn opened again over a closed record (a self-heal keeps its
   * start) is running until the spinner goes. herdr's `working` does not
   * outrank it: herdr reads the parked agent as working too.
   */
  private fileClosedTurn(t: TrackedTerminal, screen: string): TurnRecord | null {
    const id = t.session.terminalId
    if (!t.agent || !this.fileBacked.has(id)) return null
    const tail = this.histories.get(id)?.at(-1)
    if (tail === undefined || tail.final !== true || tail.endedAt < t.turnStartedAt) return null
    return detectLiveWork(screen) ? null : tail
  }

  /**
   * Is this turn over on the screen (a new "✻ Worked for 51s", no menu held up, no spinner) and
   * only its file still to say so? Then what looks like a question is most likely its reply, and
   * a moment settles it. A question drawn by the agent never stands under such a line.
   */
  private closingOnFile(t: TrackedTerminal): boolean {
    const id = t.session.terminalId
    const screen = t.session.viewportText()
    const last = lastStatusLine(screen)
    const over =
      t.agent &&
      (this.fileBacked.has(id) || this.awaitsFile(id)) &&
      last?.finished === true &&
      last.text !== t.startStatus &&
      !detectLiveWork(screen) &&
      !menuUpOnScreen(screen) &&
      this.fileClosedTurn(t, screen) === null
    if (!over) {
      t.endSeenAt = undefined
      return false
    }
    t.endSeenAt ??= Date.now()
    return Date.now() - t.endSeenAt < FILE_CLOSE_MS
  }

  /**
   * The host's own line for words it has taken but not begun
   * (cli/cookrew-acp.mjs · `  queued: <the prompt's first 60 characters>`).
   * It prints that when words arrive before its session is open or while a
   * turn runs, and then the screen goes quiet — but nothing has answered: the
   * words are still in the host's queue and it starts them itself. Reading
   * that quiet as the end rested a fresh dsh card on DONE three seconds after
   * the words were typed, with 'queued: …' as its reply, and the ledger kept
   * it (owner, 2026-12-11, screenshot of a card that never ran the prompt).
   * The turn stays open; the host runs it when it is ready.
   */
  private hostQueuedPrompt(t: TrackedTerminal): boolean {
    const harness = harnessOfCommand(t.session.command ?? '')
    if (harness === null || !HARNESS_CARDS[harness].hosted) return false
    // The last line the host drew — the delta can miss a line already polled.
    const last = t.session
      .viewportText()
      .split('\n')
      .reverse()
      .find((line) => line.trim() !== '')
    // Two spaces, as cli/host/ui.mjs prints it: the assistant's own words never carry them.
    const echo = /^ {2}queued: (.*)$/.exec(last ?? '')
    if (echo === null) return false
    const said = echo[1].replace(/\s+/g, ' ').trim()
    const prompt = (t.prompt ?? '').split('\n')[0].replace(/\s+/g, ' ').trim()
    // Its own echo, not some other prompt or an assistant line that happens to say it.
    if (prompt !== '' && said.slice(0, 60) !== prompt.slice(0, 60)) return false
    return true
  }

  /**
   * Cookrew's own host runs this agent and both of its words say the turn is
   * running: its transcript has not closed the turn, and it told herdr it is
   * working. Neither is a screen guess (harness-catalog · hosted), and its
   * screen has no spinner to say so: without this a turn quiet past
   * WORKING_TRUST_MS ended, and nothing on the screen could open it again
   * (owner, 2026-11-29: an Alma card RESTING through a build). Also opens a
   * turn begun outside the card, in the Alma app.
   */
  private hostRunsTurn(t: TrackedTerminal, reported = agentStatus(t.session.sessionName)): boolean {
    if (!t.agent || reported !== 'working') return false
    const harness = harnessOfCommand(t.session.command ?? '')
    if (harness === null || !HARNESS_CARDS[harness].hosted) return false
    return this.turnOpen(t.session.terminalId) && t.session.idleFor() < HOSTED_TRUST_MS
  }

  /**
   * The open turn on the hosted agent's file, taken up. The card's own turn
   * that ended early carries on (its prompt and its start). Any other, a turn
   * begun in the Alma app after it, opens as itself: the last turn the card
   * watched would lend it a stale prompt and a start minutes old.
   */
  private takeUpHostedTurn(t: TrackedTerminal): void {
    const open = this.histories.get(t.session.terminalId)?.at(-1)
    const fresh = open !== undefined && (t.turnStartedAt === 0 || !this.sameHostedTurn(t, open))
    if (fresh) t.turnStartedAt = 0
    this.resumeThinking(t)
    // The file's prompt, not the screen's last echo: that may still be the turn before.
    if (fresh && open) t.prompt = open.prompt
  }

  /** The card's watched turn is this record: the same prompt, begun no later than the host's catch-up allows. */
  private sameHostedTurn(t: TrackedTerminal, open: TurnRecord): boolean {
    const words = (text: string | null): string => (text ?? '').replace(/\s+/g, ' ').trim()
    return words(open.prompt) === words(t.prompt) && open.startedAt - t.turnStartedAt < HOSTED_START_SLACK_MS
  }

  private hasPendingInput(t: TrackedTerminal): boolean {
    const buffered = t.promptBuffer.trim()
    // A slash command still in the box (typed, or pasted ahead of its Enter)
    // makes the agent draw its command menu and repaint, which can re-emit
    // old "⏺ …" lines; no model turn answers it until the Enter, and a UI
    // command never opens one at all.
    if (buffered.length > 0) return !isUiCommand(buffered) && !/^\/\S*$/.test(buffered)
    return this.submittedLately(t)
  }

  /** An Enter that started nothing, recent enough that output may be its answer. */
  private submittedLately(t: TrackedTerminal): boolean {
    return t.lastSubmitAt !== 0 && Date.now() - t.lastSubmitAt < RESUME_WINDOW_MS
  }

  /**
   * Re-enter 'thinking'. From 'replied' this resumes the existing turn
   * context (prompt, snapshot, start time) so the eventual re-completion
   * records the full exchange; from a cold 'idle' (no prior turn) it opens
   * an unlabeled turn anchored at the current buffer state.
   */
  private resumeThinking(t: TrackedTerminal): void {
    const tail = this.liveHistory(t.session.terminalId).at(-1)
    const asked = this.hasPendingInput(t) || this.deliveredPrompt.has(t.session.terminalId)
    t.healedOver = !asked && tail?.seenAt !== undefined ? tail.index : null
    if (t.turnStartedAt === 0) {
      t.snapshot = t.session.fullText()
    t.outputRev += 1
      this.anchorTurn(t)
      t.startStatus = lastStatusLine(t.session.viewportText())?.text ?? null
      t.turnStartedAt = Date.now()
      // Prompt-of-record, strongest first: a confirmed native delivery's
      // EXACT text (noteDispatchDelivered — the screen may show a collapsed
      // "[Pasted text #1 …]" or a truncated echo of it, neither of which can
      // prove prompt identity at closure). Then the TUI's own echo, recovered
      // from the screen (typed before this tracker existed — reattach). Then
      // the still-buffered input of a submission on its way (its lease is held
      // from the paste to the Enter): a fresh Codex terminal has no "> prompt"
      // echo on its boot screen, so recover the prompt we actually captured
      // instead of labelling the first turn '(recovered turn)'. Words in the
      // box that nobody is submitting are the owner's draft, never a prompt.
      const id = t.session.terminalId
      const sending = this.lease.holderOf(id) !== null ? t.promptBuffer.trim() : ''
      const delivered = this.takeDeliveredPrompt(id)
      t.prompt =
        delivered ??
        sentPromptOnScreen(t.snapshot) ??
        (sending || null)
      // Boot-noise until proven otherwise: only mark input-seen if something
      // real fed this turn — a delivered dispatch prompt, or input the ask
      // had already buffered when this phantom opened.
      t.sawInputThisTurn = delivered !== null || sending.length > 0
    }
    // A prompt that starts a round settles the reply before it (hosted turns
    // and a prompt sent while the card shows its last answer).
    if (asked) this.acknowledgePreviousRound(t, t.prompt ?? '', Date.now())
    this.openTurnFacts.set(t.session.terminalId, t.turnStartedAt)
    t.phase = 'thinking'
    t.reply = null
    t.lastSubmitAt = 0
    if (!t.pollTimer) {
      t.pollTimer = setInterval(() => this.poll(t), POLL_MS)
    }
    this.scheduleTitle(t, TITLE_FIRST_MS)
    this.push(t)
  }

  /**
   * A discarded turn leaves the terminal where it rested before it: the last
   * real exchange, unread or seen. Never 'replied' over nothing — the card
   * reads 'replied' as an unread reply and ticks it done.
   */
  private rest(t: TrackedTerminal): void {
    const last = this.liveHistory(t.session.terminalId).at(-1)
    t.prompt = last?.prompt ?? null
    t.reply = last?.reply ?? null
    t.replyStartedAt = last?.startedAt ?? 0
    t.title = last?.title ?? null
    t.phase = this.restOf(t.session.terminalId, last)
    this.push(t)
  }

  /**
   * A self-heal that ended with nothing new on file (owner, 2026-11-06: First
   * Run came back unread, its last record read and no record added). A spinner
   * repainted over a read reply opens a turn nobody asked for, and its end is
   * no reply: the file is what says one exists. An agent that really did wake
   * by itself gets its record later, so the rest is owed (afterCommit).
   */
  private healedOverRead(t: TrackedTerminal): boolean {
    const over = t.healedOver
    t.healedOver = null
    const tail = this.liveHistory(t.session.terminalId).at(-1)
    return over !== null && tail?.index === over && tail.seenAt !== undefined
  }

  private poll(t: TrackedTerminal): void {
    if (t.phase !== 'thinking') return
    const elapsed = Date.now() - t.turnStartedAt
    if (elapsed < GRACE_MS) return

    // Three questions decide whether this turn is over: is the agent still
    // working, is it blocked on the human, and has it gone quiet.
    //
    // herdr's answer is used ASYMMETRICALLY, and the asymmetry is the fix for
    // a live bug: its per-pane detector can STICK (measured: 'idle' seq 1
    // under a 48s spinner, while a neighbouring pane tracked fine). A stuck
    // 'idle' that is trusted outright bypasses both the quiescence gate and
    // the spinner hold — the turn falsely ends, a checkpoint is minted, output
    // keeps flowing, self-heal reopens the turn, and the card flaps
    // READY → WORKING → endpoint-saved in a loop that spams phantom
    // checkpoints (the user watched it happen).
    //
    // So: a POSITIVE herdr signal ('working', 'blocked') may hold a turn open
    // or mark it waiting — worst case is a late turn end. A NEGATIVE one
    // ('idle') may never end a turn on its own — ending needs the observable
    // corroboration (output quiet AND no live spinner) that was always
    // required before herdr existed. Cheap to check, immune to a stuck feed.
    const reported = agentStatus(t.session.sessionName)
    // Blocked is read off the approval or question box itself, so it needs no
    // quiet to be believed: waiting at once — unless a spinner is live, which
    // is the answer already running while herdr's blocked goes stale.
    const closing = this.closingOnFile(t)
    if (reported === 'blocked' && !closing && this.blockedOnScreen(t) && !this.blockedIsStale(t)) {
      this.raiseWait(t)
      return
    }
    // A menu is its own proof, and herdr often reads such a pane as done: no
    // quiet to sit out, or the rows would come up to 2.5 s late.
    const screen = t.session.viewportText()
    if (this.menuWaits(screen)) {
      this.raiseWait(t)
      return
    }
    // Hold while herdr says working — this survives long silent tool calls,
    // which is the feed's real value — but not FOREVER: a detector stuck at
    // 'working' would otherwise pin the turn open for the rest of the run.
    //
    // Unless the agent's own file has closed this turn and no spinner runs:
    // herdr reads an agent parked on its subagents as `working` too (measured
    // 2026-12-02, under "✻ Waiting for 1 background agent to finish"), and
    // their clocks repaint every second, so this hold never let go.
    const closed = this.fileClosedTurn(t, screen)
    if (closed === null && reported === 'working' && t.session.idleFor() < WORKING_TRUST_MS) return
    // A hosted agent's own two words, past that bound: the turn is running.
    if (this.hostRunsTurn(t, reported)) return
    // A NEW finished status line ("✻ Baked for 16s") as the screen's last one
    // is the turn's own end: a short settle is enough. New = not the line that
    // was last when this turn opened — that one is the previous turn's, still
    // on screen while a new prompt waits for its first spinner. herdr only
    // vetoes here ('working' held above, 'blocked' taken above); its 'done'
    // and 'idle' arrive interchangeably at a turn's end (measured).
    //
    // The agent's own file closing this turn is its end, and needs no quiet:
    // parked on its subagents, Claude repaints their clocks every second and
    // the quiet never comes (fileClosedTurn).
    const idle = t.session.idleFor()
    if (closed === null) {
      if (idle < DONE_SETTLE_MS) return
      if (idle < QUIESCENCE_MS) {
        const last = lastStatusLine(t.session.viewportText())
        if (!last?.finished || last.text === t.startStatus) return
      }
    }

    const delta = diffOutput(t.snapshot, t.session.fullText())
    // Agents pause well past quiescence mid-turn (long tool calls, slow
    // output). While the tail still shows an in-flight spinner the turn is
    // NOT over — hold it open, REGARDLESS of what the feed claims: the screen
    // is the corroboration a stuck 'idle' cannot fake.
    const glanceStatus = parseAgentGlance(delta).status
    if (glanceStatus !== null && isLiveStatus(glanceStatus)) return
    const lines = cleanTurnLines(delta).filter((l) => !this.isPromptEcho(l, t.prompt))
    // The host took the words and has not begun them: quiet is the queue, not the reply.
    if (this.hostQueuedPrompt(t)) return
    if (closing && (reported === 'blocked' || detectAttention(lines))) return
    if ((reported === 'blocked' && !this.blockedIsStale(t)) || detectAttention(lines, closed?.reply) || menuUpOnScreen(t.session.viewportText())) {
      // Blocked on the human — keep the poll alive; handleData resumes
      // 'thinking' when output flows again.
      this.raiseWait(t)
      return
    }
    // Prefer the parsed final assistant message over the raw tail — the tail
    // includes tool-call noise (Bash(...) / ⎿ result lines).
    const finalMessage = parseAgentGlance(delta).message
    t.reply = closed !== null && closed.reply.length > 0 ? closed.reply : (finalMessage ?? tailLines(lines, REPLY_TAIL).join('\n').trim())
    t.replyStartedAt = closed?.startedAt ?? t.turnStartedAt
    t.phase = 'replied'
    const id = t.session.terminalId
    this.stopTurnTimers(t)
    // The scrape watched this turn end — the A4 open-turn fact it minted is
    // resolved, discard paths included (a discarded boot phantom is not work
    // in flight either).
    this.openTurnFacts.delete(id)
    // Scrape-authority terminals settle their input-provenance facts here
    // (Sol r11 P0-2): the turn's completion is their only downstream witness.
    if (!this.writesFromFile(id) && t.turnStartedAt > 0) {
      this.witnessSettledScrapeTurn(id, t.turnStartedAt)
    }
    // A promptless self-heal turn that ALSO never saw user input is boot
    // noise — a fresh agent's boot screen (e.g. Codex) tripping self-heal,
    // not an exchange. Recording it as '(recovered turn)' would mint a
    // phantom checkpoint and shift every later index, so discard it (boot
    // output in the reply is not a real turn). A promptless turn that DID see
    // input keeps the synthetic label; session-bound agents additionally get
    // the real turn from the session-file reconcile.
    // Use the STICKY per-turn flag, not lastSubmitAt: resumeThinking resets
    // lastSubmitAt to 0, so a first ask that merged into a boot phantom would
    // otherwise finalize looking input-less and be discarded (the Codex
    // first-ask drop). sawInputThisTurn survives the resume.
    if (this.writesFromFile(id) && this.healedOverRead(t)) {
      this.owedRest.add(id)
      this.rest(t)
      return
    }
    if (t.prompt === null && !t.sawInputThisTurn) {
      this.rest(t)
      return
    }
    // A typed slash command (/rewind, /clear …) is a UI action, not an
    // exchange — the session file records it as a command, not a user
    // message, so a scrape checkpoint here would break the 1:1 with the
    // session list. Discard it; a real '/…' prompt, and a command that ran a
    // turn (session-turns.ts · slashCommandOf), are re-added on reconcile.
    if (t.prompt !== null && isCommandPrompt(t.prompt)) {
      // A command that ran a model turn (a skill) printed a finished-turn
      // line: its reply is real and unread. Anything else rests.
      if (detectTurnEnded(delta)) this.push(t)
      else this.rest(t)
      return
    }
    // A real exchange just ended: announce how long it took (latency spec
    // p95-p98). Emitted past the two discards above, so the samples are
    // turns somebody actually waited on — never a boot screen tripping
    // self-heal, never a typed slash command.
    //
    // The tracker does not reach the event log itself — index.ts translates
    // this into store.recordEvent, so latency enters through the same
    // choke-point as every other event and cannot diverge from it.
    //
    // STEP 4: the session file is a file-backed terminal's record. Appending
    // here would be a second writer of the same exchange — historically it
    // landed a uuid-less duplicate that dedupePhantomEchoes then had to
    // throw away. The live turn above (phase, glance, reply, pendingInput)
    // is still ours; only the durable write belongs to the file. The Sous
    // title does NOT get dropped: it lands on the record the reconcile
    // already created for this turn, and if that record has not arrived yet
    // the backfill pump fills it. The latency emit still fires — marked in
    // scrapeEmitted so the file closer enriching the SAME exchange with its
    // dispatch closure never mints a second public sample.
    if (this.writesFromFile(id)) {
      if (t.turnStartedAt > 0) {
        this.noteScrapeEmitted(id, t.turnStartedAt, t.prompt)
        this.emitCompletedTurn(id, Date.now() - t.turnStartedAt, t.turnStartedAt, t.prompt)
      }
      this.push(t)
      const reconciled = this.liveTurnRecordIndex(t)
      if (reconciled !== null) void this.finalizeTitle(t, reconciled)
      return
    }
    // SCRAPE-owned history: the record is appended and deduped BEFORE the
    // completion event fires (Sol r2 P0). The 'turn' listener runs
    // synchronously and closes a dispatch against the history it can see at
    // that instant — emitting first handed it the PREVIOUS exchange as the
    // tail (or an empty history on a first turn), and the dispatch was
    // billed against a turn it did not commission.
    const appended = appendTurnRecord(this.liveHistory(id), {
      prompt: t.prompt ?? RECOVERED_PROMPT_LABEL,
      reply: t.reply,
      ...(t.title !== null ? { title: t.title } : {}),
      ...(t.turnStartLine !== null ? { scrollLine: t.turnStartLine } : {}),
      startedAt: t.turnStartedAt,
      endedAt: Date.now()
    })
    // A split-echo double-submit lands a uuid-less scrape record next to the
    // reconciled uuid original — drop it here so it never persists or shows,
    // instead of waiting for the next reconcile to full-replace it away.
    const newRecord = appended[appended.length - 1]
    const deduped = dedupePhantomEchoes(appended)
    this.setHistory(id, deduped)
    // THE ONE SURVIVING CONVERSATION WRITE (T4). Reached only past the
    // writesFromFile return above, so it is a scrape-source card by
    // construction — the harness has no session file and this is the only
    // record its history will ever have.
    this.persistScrape(id, deduped)
    const survived = deduped.some((r) => r.index === newRecord.index)
    if (t.turnStartedAt > 0) {
      const recordIndex = survived ? newRecord.index : deduped[deduped.length - 1]?.index
      this.emitCompletedTurn(
        id,
        Date.now() - t.turnStartedAt,
        t.turnStartedAt,
        t.prompt,
        recordIndex
      )
    }
    this.push(t)
    // Skip the title pass when the just-appended turn was itself the phantom.
    if (survived) {
      void this.finalizeTitle(t, newRecord.index)
    }
  }

  /**
   * The reconciled record covering the turn that just finished, when it is
   * already there and still untitled — the target for the final Sous pass on
   * a file-backed terminal. Null when the reconcile has not caught up yet
   * (the backfill pump titles it on a later tick) or the record is titled.
   */
  private liveTurnRecordIndex(t: TrackedTerminal): number | null {
    const history = this.liveHistory(t.session.terminalId)
    const last = history[history.length - 1]
    if (!last || last.title !== undefined) return null
    return promptsMatch(t.prompt ?? '', last.prompt) ? last.index : null
  }

  private stopTurnTimers(t: TrackedTerminal): void {
    this.stopMenuLeaving(t)
    if (t.pollTimer) {
      clearInterval(t.pollTimer)
      t.pollTimer = null
    }
    if (t.titleTimer) {
      clearTimeout(t.titleTimer)
      t.titleTimer = null
    }
  }

  /**
   * Final Sous pass once a turn completed: summarize prompt + full reply and
   * back-fill the freshly appended TurnRecord. This is what gives short
   * turns (which end before any mid-turn refresh fires) their title.
   *
   * ONE RECORD, ONE MARK (Sol r6's indexed delta, become T4's mark). A title
   * is an annotation-only change to ONE record: locate it, replace just that
   * slot in the tracker-private buffer (the sanctioned in-place bend — see
   * `histories`), and write ONE mark on that record's stream identity. A
   * scrape-source card additionally re-persists its history, because the
   * ledger is the only record it has; a file-backed one writes no
   * conversation at all, which is the whole of T4.
   *
   * The record is normally the tail; when a newer turn landed while Sous
   * summarized, lastPositionOfIndex finds it anyway — correctness never rides
   * on position.
   */
  private async finalizeTitle(t: TrackedTerminal, recordIndex: number): Promise<void> {
    // Breaker open or busy: the record stays untitled and the pump owns it.
    if (this.sousReady() !== 'ready') return
    const gen = t.titleGen
    let title: string | null
    try {
      title = await this.summarize({
        prompt: t.prompt ?? '',
        tools: [],
        lines: (t.reply ?? '').split('\n')
      })
    } catch (error) {
      this.logTitleThrow(t, gen, 'finalize', error)
      return
    }
    if (title === null) return
    const id = t.session.terminalId
    const history = this.histories.get(id)
    const at = history === undefined ? -1 : lastPositionOfIndex(history, recordIndex)
    if (history !== undefined && at !== -1) {
      const titled = { ...history[at], title }
      history[at] = titled
      this.snapshots.delete(id)
      this.mark(id, titled, { title })
      this.persistScrape(id, history)
    }
    // Only retitle the live card if no new turn started while summarizing.
    if (this.tracked.get(id) === t && t.titleGen === gen && t.phase === 'replied') {
      t.title = title
      this.push(t)
    }
  }

  private isPromptEcho(line: string, prompt: string | null): boolean {
    if (!prompt) return false
    const trimmed = line.trim()
    return trimmed === prompt || trimmed === `> ${prompt}`
  }

  private schedulePush(terminalId: string): void {
    const t = this.tracked.get(terminalId)
    if (!t || t.pushTimer) return
    t.pushTimer = setTimeout(() => {
      t.pushTimer = null
      this.push(t)
    }, PUSH_THROTTLE_MS)
  }

  private push(t: TrackedTerminal): void {
    const activity = this.activityOf(t.session.terminalId)
    if (activity) this.emit('activity', activity)
  }

  /** Why the last turn failed, on an agent at rest on it. */
  private failureAtRest(terminalId: string, phase: TurnPhase): Pick<TerminalActivity, 'failure'> {
    if (phase !== 'replied' && phase !== 'idle') return {}
    const failure = this.histories.get(terminalId)?.at(-1)?.failure
    return failure === undefined ? {} : { failure }
  }

  private activityOf(terminalId: string): TerminalActivity | null {
    const t = this.tracked.get(terminalId)
    if (!t) return null
    const inTurn = t.phase === 'thinking' || t.phase === 'waiting'
    /**
     * The expensive half, reused while nothing has arrived.
     *
     * Each of these walks the WHOLE xterm buffer — 7.3ms per full 5000-line
     * pane, measured — and activityOf runs once per tracked terminal per
     * /api/state and /api/activity. At 15 terminals that was ~110ms of buffer
     * walking per request before any diffing, and the diff itself grows with
     * the gap between samples: diffOutput's `startsWith` fast path fails
     * whenever a TUI repaints in place, which agent panes do constantly, so it
     * falls back to splitting a ~500KB string twice.
     *
     * Nothing here can change without output arriving or the diff base moving,
     * and both bump outputRev. Phase is in the key because it selects which
     * branch produced the values.
     */
    /**
     * The key names EVERYTHING the derived values read, not just the path I
     * first thought of.
     *
     * outputRev alone was not a gate. A resize rewraps the mirror and emits
     * 'replay', not 'data', so the revision stood still while both branches
     * changed underneath it — fullText() over a rewrapped buffer, and
     * viewportText()'s window, which is `buffer.length - screen.rows`. On a
     * QUIET pane nothing arrives to correct it, so the stale tail was not
     * bounded at all. Geometry is in the key so no future path that reflows
     * the buffer can slip past by choosing a different event; the 'replay'
     * listener covers reflows that leave the dimensions alone.
     *
     * `prompt` is here because `lines` filters the prompt echo out of the
     * delta, so a prompt change re-derives even with no new output.
     *
     * Read ONCE, and used for both the comparison and the stamp: sampling the
     * revision twice invites the two to disagree.
     */
    const key = `${t.outputRev}|${t.phase}|${t.session.cols}x${t.session.rows}|${t.prompt}`
    const cached = t.activityCache
    const derived: DerivedActivity =
      cached !== null && cached.key === key
        ? cached.derived
        : (() => {
            // The glance parser needs the RAW delta (status lines are chrome
            // that cleanTurnLines strips); the display tail uses the cleaned one.
            const rawDelta = inTurn ? diffOutput(t.snapshot, t.session.fullText()) : ''
            const fresh: DerivedActivity = {
              lines: inTurn
                ? tailLines(
                    cleanTurnLines(rawDelta).filter((l) => !this.isPromptEcho(l, t.prompt)),
                    SUMMARY_TAIL
                  )
                : tailLines(cleanTurnLines(t.session.viewportText()), SUMMARY_TAIL),
              // The whole screen: a question tool's rows run past the tail
              // above. The viewport only: a mirror's scrollback can hold old
              // frames, and a question over another's rows is worse than none.
              waitChoice: t.phase === 'waiting' ? this.shownChoice(t) : null,
              glance: t.agent && inTurn ? parseAgentGlance(rawDelta) : null,
              // Clip signal only when the tail is settled — mid-turn the
              // renderer shows the whole live stream anyway.
              tailLines: inTurn || !t.agent ? null : latestTailLines(t.session.fullText())
            }
            t.activityCache = { key, derived: fresh }
            return fresh
          })()
    const lines = derived.lines
    const pending = t.promptBuffer.trim()
    // The CACHED reading (see PtySession.paneScrollStateCached). On the herdr
    // host backend the exact one forks the CLI inline, and this line ran once
    // per tracked terminal per push — 94.5% of all main-thread JS. Anchors keep
    // the exact read; an activity chip does not need one.
    const pane = t.session.paneScrollStateCached?.() ??
      t.session.paneScrollState?.() ?? { scrollRow: null, historySize: null }
    return {
      terminalId,
      agent: t.agent,
      phase: t.phase,
      waitSeq: t.waitSeq,
      asked: t.sawInputThisTurn,
      prompt: t.prompt,
      pendingInput: pending.length > 0 ? pending : null,
      ...(t.unsent && pending.length > 0 ? { unsent: true as const } : {}),
      lines,
      // A menu taller than the viewport comes from the pane's own read (index.ts).
      waitChoice: derived.waitChoice ?? (t.phase === 'waiting' ? (this.backendPhase.get(terminalId)?.choice ?? null) : null),
      reply: t.reply,
      glance: derived.glance,
      title: t.title,
      turnCount: this.historyCount(terminalId),
      turnStartedAt: inTurn ? t.turnStartedAt : null,
      ...(t.phase === 'replied' && t.replyStartedAt > 0 ? { replyStartedAt: t.replyStartedAt } : {}),
      ...this.failureAtRest(terminalId, t.phase),
      turnStartLine: inTurn ? t.turnStartLine : null,
      // ONE combined tmux round-trip for both fields (optional-called; fakes
      // may not implement it). Deliberately NOT gated off during a turn: the
      // user can be in copy-mode WHILE the agent streams (scroll→step's main
      // case), and scrollBase must convert anchors at any time. Cost is one
      // ~2ms display-message per throttled push (≥250ms apart per terminal).
      scrollRow: pane.scrollRow,
      scrollBase: pane.historySize,
      tailLines: derived.tailLines,
      dispatchId: this.pendingDispatch.get(terminalId)?.id ?? null,
      updatedAt: Date.now()
    }
  }
}
