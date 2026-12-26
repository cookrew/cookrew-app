// Continuous reconcile of TurnRecords against agent session files.
//
// Each watched terminal's session file (Claude's ~/.claude/projects JSONL,
// a Codex rollout, a Pi per-node session — the harness's `parseTurns` picks
// the shape) is polled with a debounced mtime+size check; on growth ONLY the
// appended bytes are read and fed to a resumable accumulator, so a live
// fleet's poll cost is O(Δbytes), never O(file). A shrink, a file that no
// longer ends as it was read (written over, or cut back and written on:
// endStands), or a dev/ino change (rotation) resets the accumulator and pays
// one full re-parse — that is the rewind/rotation path and is allowed to be
// O(S). A file that was only touched is not read at all (`claude --resume`
// touches the one it opens). A daemon's first read of a file goes on from
// what the daemon before it kept of that file (kept-sync.ts), when the file
// still begins as it did. The PTY tracker keeps owning the live phase; this
// owns the durable record.
//
// Owning it also means DECLARING it (step 4, checkpoint-as-identity): this is
// the only place that takes a terminal off the tracker's scrape path, and it
// does so from evidence — a reconcile that actually landed — never from the
// harness's declared capability. A terminal is handed back to the scrape the
// moment that evidence lapses: a rebind to a different file, an unwatch, a
// dispose. The rule is that at every instant SOMETHING is recording history.

import { closeSync, openSync, readSync, statSync } from 'node:fs'
import {
  type HistoryDelta,
  type SessionTurnAccumulator,
  type StreamingTurnParser
} from '../shared/session-turns'
import type { TurnRecord } from '../shared/turn'
import { KEPT_SYNC_EDGE_BYTES, type KeptSyncSnapshot, type KeptSyncStore } from './kept-sync'
import type { TurnTracker } from './turn-tracker'

/**
 * The delta seam (Sol r4 P1): TurnTracker gains applyHistoryDelta — apply an
 * O(delta) history change, with records() as the recovery projection when
 * the delta cannot land (see HistoryDelta's apply contract). The method is
 * feature-checked at the call site and the check is PERMANENT compatibility:
 * a tracker without it is always legal, just O(history) via replaceHistory.
 */
type DeltaCapableTracker = TurnTracker & {
  applyHistoryDelta?: (
    terminalId: string,
    delta: HistoryDelta,
    records: () => TurnRecord[],
    source?: { sessionFile?: string }
  ) => void
}

const DEFAULT_POLL_MS = 2000

/**
 * Consecutive quiet polls (no byte GROWTH — an mtime touch is not work, and
 * `claude --resume` touches without appending) a RELEASED terminal survives
 * before it drains to a suspended signature. Thirty seconds at the default
 * poll: long enough that a turn's ordinary pauses never drain mid-work,
 * short enough that a quiet background fleet returns to zero cost. Drain is
 * the v5 replacement for a manual tracking flag — there is nothing to
 * forget, so nothing can leak.
 */
export const DRAIN_TICKS = 15

/**
 * Consecutive polls without byte growth after which a terminal that CLAIMS
 * to be mid-turn (hooks.isInTurn) is reported stale: the bound file is not
 * receiving the work, which is the rotated-session signature (`claude
 * --resume` under the same pane writes a NEW file). Shorter than the drain
 * window — staleness is a rebind trigger, not a shutdown — and counted on a
 * separate clock: a shrink or growth resets it, an mtime touch does not.
 */
export const STALE_TICKS = 10

/**
 * Quiet (no byte GROWTH) polls after which a positive STATUS hold
 * (hooks.holdOpen) stops being believed: ~60s at the default poll, mirroring
 * the TurnTracker's WORKING_TRUST_MS rationale — a stuck herdr feed entry
 * whose terminal writes nothing was observed in the wild, and an unbounded
 * trust would hold that watch (and its stale-probe cycle) open forever. A
 * genuinely working agent grows its file, which resets the quiet count and
 * re-earns the trust. Pins, subscribers and holdFact are DELIBERATELY
 * exempt: they are first-party facts with owned lifecycles, not third-party
 * claims.
 */
export const HOLD_TRUST_TICKS = 30

/** Session-file lines → TurnRecords; one per 'file'-capable harness. */
export type SessionTurnParser = (lines: string[]) => TurnRecord[]

export interface SessionTurnSyncHooks {
  /**
   * A poll found the file unchanged. This is the settle confirmation the
   * file-observer dispatch closure needs: a record that was CURRENT on the
   * last growth poll and is still the tail one quiet poll later belongs to
   * a finished turn, not a stream in flight. Fired for every watched
   * terminal; the handler decides whether anything is armed.
   */
  onQuiet?: (terminalId: string) => void
  /**
   * SOFT hold: positive THIRD-PARTY evidence of in-flight work (herdr
   * agent_status working/blocked). A HOLD, not a reset: quiet ticks keep
   * accumulating while it returns true, so the drain fires on the first
   * quiet tick after the hold clears rather than starting a fresh window.
   * Believed only under HOLD_TRUST_TICKS quiet polls — a status claim whose
   * file writes nothing for a minute is a stuck feed, not a turn.
   */
  holdOpen?: (terminalId: string) => boolean
  /**
   * HARD hold: a FIRST-PARTY owned fact that a turn is open (the tracker's
   * observed-turn fact — a prompt it saw delivered, a turn it saw start).
   * EXEMPT from the HOLD_TRUST_TICKS cap, exactly like pins and subscribers:
   * the fact has an owned lifecycle (cleared on finality/interruption), so
   * expiring it on the status feed's quiet clock silently dropped genuine
   * long silent human turns after ~60s (Sol r3 P1 — the observed-turn fact
   * was accidentally given the status feed's expiry). Facts are not claims;
   * only the third-party holdOpen wears the trust cap.
   */
  holdFact?: (terminalId: string) => boolean
  /** The tracker believes a turn is running on this terminal. Gates onStale
   *  — a quiet file under an idle agent is rest, not rot. */
  isInTurn?: (terminalId: string) => boolean
  /**
   * STALE_TICKS polls without byte growth while isInTurn: the watched file
   * is not receiving the claimed work (rotation candidate). Reported at most
   * once per window; the counter is reset BEFORE the call so a rebind inside
   * the handler installs a fresh entry that is not clobbered afterwards.
   * After a report the watch is SUPPRESSED until the file shows any stat
   * delta or the binding generation changes (watch/rebind) — identical
   * evidence must not launch a rotation scan every window forever.
   */
  onStale?: (terminalId: string) => void
  /**
   * The session-file watch spec for a terminal that has never been watched
   * (no live entry, no dormant signature) — lets subscribe() start the watch
   * a remote viewer is entitled to (Sol round-2 #3: a subscriber must ENSURE
   * a watch exists, not merely hold one that happens to be there). Return
   * null for terminals with no file-derived history (scrape harness, plain
   * shell, unbound session); the subscription then holds nothing, honestly.
   */
  resolveWatch?: (terminalId: string) => { file: string; parse: SessionTurnParser } | null
}

export interface SessionWatchOptions {
  /**
   * Skip the synchronous first reconcile — the accept path must not pay a
   * full-file parse inline; the poll timer covers it within one tick.
   */
  deferInitial?: boolean
}

const EMPTY = Buffer.alloc(0)
const NEWLINE = 0x0a

/**
 * Bytes read and decoded at a time. A session file reaches the parser in
 * spans of this size, each cut at its last newline, so no read builds one
 * string of the whole file. Node refuses a string past about 512 MB: a
 * transcript that large made the whole read throw, and every poll read all
 * of it again.
 */
export const FEED_SPAN_BYTES = 32 * 1024 * 1024

/**
 * The last KEPT_SYNC_EDGE_BYTES of `before` followed by `fed`: the bytes just
 * before the place a parser was fed to, by which a later daemon tells that
 * the file still begins as it did (kept-sync.ts). A copy: a view would keep a
 * whole span alive behind a few bytes.
 */
export function edgeAfter(before: Buffer, fed: Buffer): Buffer {
  if (fed.length === 0) return before
  if (fed.length >= KEPT_SYNC_EDGE_BYTES) return Buffer.from(fed.subarray(fed.length - KEPT_SYNC_EDGE_BYTES))
  const joined = Buffer.concat([before, fed])
  return joined.length > KEPT_SYNC_EDGE_BYTES ? Buffer.from(joined.subarray(joined.length - KEPT_SYNC_EDGE_BYTES)) : joined
}

/**
 * Feed the bytes [start, end) to a parser as complete lines, a span at a
 * time. The tail past the last newline is a line still being written: it is
 * held as bytes (UTF-8 must not be decoded split) and returned as the carry.
 * `at` is how far the reads really got, short of `end` when the file shrank
 * under them. `edge` is the end of what was fed as lines, their last newline
 * included (edgeAfter); empty when no line was.
 */
export function feedSpans(
  read: (start: number, end: number) => Buffer,
  start: number,
  end: number,
  carry: Buffer,
  feed: (lines: string[]) => void,
  spanBytes = FEED_SPAN_BYTES
): { carry: Buffer; at: number; edge: Buffer } {
  let held = carry
  let at = start
  let edge: Buffer = EMPTY
  while (at < end) {
    const span = read(at, Math.min(at + spanBytes, end))
    if (span.length === 0) break
    at += span.length
    const data = held.length === 0 ? span : Buffer.concat([held, span])
    const boundary = data.lastIndexOf(NEWLINE)
    if (boundary === -1) {
      held = data
      continue
    }
    feed(data.toString('utf8', 0, boundary).split('\n'))
    edge = edgeAfter(edge, data.subarray(0, boundary + 1))
    // A copy: a view would keep the whole span alive behind a few bytes.
    held = Buffer.from(data.subarray(boundary + 1))
  }
  return { carry: held, at, edge }
}

interface WatchedFile {
  file: string
  mtimeMs: number
  /** Bytes read from the file so far — the resume offset for the next read. */
  size: number
  /** File identity: a changed dev/ino is a rotation, never an append. */
  dev: number
  ino: number
  parse: SessionTurnParser
  /** Resumable parser state; null forces the next reconcile to full-parse. */
  acc: SessionTurnAccumulator | null
  /**
   * Trailing bytes past the last newline — a line still being written. Held
   * as BYTES (not text): a UTF-8 sequence split across reads must not be
   * decoded until whole. Fed only once its newline arrives.
   */
  carry: Buffer
  /** The bytes just before the place the accumulator was fed to (edgeAfter): `size` less the carry. */
  edge: Buffer
  /**
   * Exact tracker array produced by the last successful reconcile. Null with
   * an accumulator beside it: the tracker was not handed that accumulator's
   * records (a parked file whose tracker moved on, see watch()), so the next
   * reconcile goes on from it and hands them over whole.
   */
  history: TurnRecord[] | null
  /** Focus left this terminal: drain after DRAIN_TICKS without growth. */
  draining: boolean
  /** Consecutive polls without byte growth, counted only while draining. */
  drainTicks: number
  /** Consecutive polls without byte growth, on the stale clock (fix 6). */
  staleTicks: number
  /**
   * A stale report went out for the CURRENT evidence (stat unchanged since).
   * Any stat delta — growth, shrink, rotation, even a bare mtime touch — or
   * a fresh binding generation (watch/rebind) clears it; until then the
   * stale clock may run but must not re-report the same stuck picture.
   */
  staleReported: boolean
}

/** What the reads have cost since this daemon started (GET /api/health · residency). */
export interface SessionSyncStats {
  /** Files read from their first byte, and the bytes of them. */
  readonly wholeReads: number
  readonly wholeReadBytes: number
  /** Reads of what a file gained, and their bytes. */
  readonly grownReads: number
  readonly grownBytes: number
  /** Parked files that were watched again and had to be read whole, and how long they were then. */
  readonly parkedWholeReads: number
  readonly parkedWholeBytes: number
  /**
   * Reads that went on from an accumulator the tracker had not been handed,
   * the bytes they still read, and the bytes before those, which a read from
   * the first byte would have read again.
   */
  readonly resumedReads: number
  readonly resumedBytes: number
  readonly resumedSkippedBytes: number
  /** The reads from a first byte again, by what made them so (WholeReadWhy). */
  readonly wholeWhy: Readonly<Record<WholeReadWhy, number>>
  /** Files found as long as they were with another time on them, still ending as they did: not read. */
  readonly touches: number
  /** Watches begun with nothing in memory to go on from, and rebinds onto another file. */
  readonly freshWatches: number
  readonly rebinds: number
}

/**
 * Why a read began at a file's first byte. Counted since a transcript of 86 MB
 * was read whole again in the middle of an ordinary turn, twice in two hours
 * (owner's Mac, 2026-12-26), and nothing the daemon said told which of these it was.
 * - first: nothing of the file was in memory, and nothing kept of it could be gone on from;
 * - lost: its records were held, the accumulator that made them was not;
 * - replaced: another file is at the path;
 * - shrunk: it is shorter than it was read;
 * - rewritten: it is as long or longer, and no longer holds what was read last (endStands).
 */
export type WholeReadWhy = 'first' | 'lost' | 'replaced' | 'shrunk' | 'rewritten'

const NO_READS: SessionSyncStats = {
  wholeReads: 0,
  wholeReadBytes: 0,
  grownReads: 0,
  grownBytes: 0,
  parkedWholeReads: 0,
  parkedWholeBytes: 0,
  resumedReads: 0,
  resumedBytes: 0,
  resumedSkippedBytes: 0,
  wholeWhy: { first: 0, lost: 0, replaced: 0, shrunk: 0, rewritten: 0 },
  touches: 0,
  freshWatches: 0,
  rebinds: 0
}

/** A file as one stat sees it. */
interface FileSight {
  dev: number
  ino: number
  size: number
  mtimeMs: number
}

/**
 * Whether a file can still begin with what an accumulator was fed up to
 * `held`: the same file, and no shorter. That is all a stat can say. A file
 * as long as it was with another time on it was written over, or only
 * touched, and one that is longer may have been cut back first: what it
 * holds where the read ended tells them apart (SessionTurnSync.endStands,
 * and the kept store's own edge), so whoever asks this looks there next.
 */
const goesOn = (held: FileSight, now: FileSight): boolean =>
  now.dev === held.dev && now.ino === held.ino && now.size >= held.size

/** Why a read of `watched` that nothing could be gone on from begins at the file's first byte. */
function whyWhole(watched: Pick<WatchedFile, 'acc' | 'history' | 'dev' | 'ino' | 'size'>, now: FileSight): WholeReadWhy {
  if (watched.acc === null) return watched.history === null ? 'first' : 'lost'
  if (now.dev !== watched.dev || now.ino !== watched.ino) return 'replaced'
  return now.size < watched.size ? 'shrunk' : 'rewritten'
}

/** What a read goes on from, when it does not begin at the file's first byte. */
interface ReadBase {
  acc: SessionTurnAccumulator
  /** How far in the accumulator was fed, the carry included. */
  from: number
  carry: Buffer
  edge: Buffer
  /** It was kept by an earlier daemon (kept-sync.ts), not held in memory by this one. */
  kept: boolean
}

export class SessionTurnSync {
  private watched = new Map<string, WatchedFile>()
  /** Last verified signature survives a workspace-switch unwatch/reattach. */
  private dormant = new Map<string, WatchedFile>()
  /** In-flight work (a dispatch) holding a released terminal open. */
  private pinned = new Set<string>()
  /** Live viewers (reference-counted): a watched terminal may not drain. */
  private subscribers = new Map<string, number>()
  private timer: NodeJS.Timeout | null = null
  private counts: SessionSyncStats = NO_READS

  constructor(
    private turns: TurnTracker,
    private pollMs = DEFAULT_POLL_MS,
    private hooks: SessionTurnSyncHooks = {},
    /** Where an accumulator's state is kept for the next daemon, or null to keep none (kept-sync.ts). */
    private kept: KeptSyncStore | null = null
  ) {}

  /** What the reads have cost so far. */
  stats(): SessionSyncStats {
    return this.counts
  }

  /**
   * Start reconciling a terminal against its session file (idempotent).
   *
   * `parse` is REQUIRED and must be the harness's own parser — the one whose
   * indices equal that harness's trace-block indices. It used to default to
   * Claude's, which meant a harness that forgot to wire `parseTurns` silently
   * got a parser for a file format it does not have: zero records, or worse,
   * records in an index space nothing else shares. That is the divergence
   * class this module exists to prevent, so it is now a compile error.
   */
  watch(
    terminalId: string,
    file: string,
    parse: SessionTurnParser,
    opts: SessionWatchOptions = {}
  ): void {
    // A LIVE WATCH ON THE SAME FILE IS LEFT ALONE. The linger re-watches a
    // terminal on every `working` status event (lazy-terminal.ts), and this
    // used to treat that live entry like a dormant one: it kept the verified
    // history only while the tracker's memoized snapshot was the same object
    // — which every commit replaces — and otherwise swapped in a fresh
    // null-history entry and a full re-parse. A 140 MB transcript was parsed
    // again on each status event, and the probation sweep (dispatch.ts ·
    // observerLive) read the null as "never materialized" and interrupted
    // asks the agent had answered (the dispatch ledger, 2026-10-11, after a
    // restart put every pane on the lazy path). Rotation is not lost by
    // returning here: reconcile() compares the inode on every poll and
    // re-parses whole when it moves. Only the drain and stale clocks restart,
    // exactly as the resume paths below restart them.
    const live = this.watched.get(terminalId)
    if (live && live.file === file && live.parse === parse) {
      this.watched.set(terminalId, {
        ...live,
        draining: false,
        drainTicks: 0,
        staleTicks: 0,
        staleReported: false
      })
      if (opts.deferInitial !== true) this.reconcile(terminalId)
      this.ensureTimer()
      return
    }
    const prior = this.dormant.get(terminalId)
    this.dormant.delete(terminalId)
    if (prior && prior.file === file && prior.parse === parse && (prior.history !== null || prior.acc !== null)) {
      try {
        const stat = statSync(file)
        const historyIntact = prior.history !== null && this.turns.history(terminalId) === prior.history
        const sameInode = stat.dev === prior.dev && stat.ino === prior.ino
        if (
          historyIntact &&
          sameInode &&
          stat.mtimeMs === prior.mtimeMs &&
          stat.size === prior.size
        ) {
          // Exact same source and bytes as the last successful reconcile. The
          // TurnTracker intentionally retains history across a workspace
          // detach, so reparsing hundreds of MB cannot make it more exact.
          // Presence pins: a watch() is focus (or a fresh dispatch), so any
          // pending drain is cancelled.
          this.watched.set(terminalId, {
            ...prior,
            draining: false,
            drainTicks: 0,
            staleTicks: 0,
            staleReported: false
          })
          this.turns.setHistorySource(terminalId, 'file')
          this.ensureTimer()
          return
        }
        // Dormant GROWTH (same inode, size only moved forward, retained
        // accumulator): re-adopt the suspended parser state and byte offset
        // so the reconcile reads the appended span only — reattaching a
        // parked workspace costs O(Δ), never a full re-parse (Sol round-2
        // #4a). A shrink, a rotation, or a lost accumulator falls through to
        // the fresh entry below: one whole-file parse, the designed path.
        if (historyIntact && sameInode && prior.acc !== null && stat.size > prior.size) {
          this.watched.set(terminalId, {
            ...prior,
            draining: false,
            drainTicks: 0,
            staleTicks: 0,
            staleReported: false
          })
          this.turns.setHistorySource(terminalId, 'file')
          if (opts.deferInitial !== true) this.reconcile(terminalId)
          this.ensureTimer()
          return
        }
        // THE TRACKER'S HISTORY MOVED ON WHILE THIS WAS PARKED: a title landed,
        // a reply was read, the scrape wrote a turn. Each replaces the array
        // `historyIntact` compares, and an agent at rest is parked within half
        // a minute, so this was the usual case at the start of a turn, and the
        // whole transcript was parsed again for it (186 MB, half a second of
        // this thread, on the owner's Mac, 2026-12-26). The parked accumulator
        // still says what the file said up to its offset: the reconcile goes on
        // from it, reads what the file gained, and hands the tracker the whole
        // of its records, as a first read does. Nothing else is trusted that
        // growth did not trust already: the reconcile looks at where the read
        // ended before it goes on (endStands), for a file that is longer and
        // for one that is only as long with another time on it.
        if (prior.acc !== null && goesOn(prior, stat)) {
          this.watched.set(terminalId, {
            ...prior,
            history: null,
            draining: false,
            drainTicks: 0,
            staleTicks: 0,
            staleReported: false
          })
          this.turns.setHistorySource(terminalId, 'awaiting')
          if (opts.deferInitial !== true) this.reconcile(terminalId)
          this.ensureTimer()
          return
        }
        this.counts = {
          ...this.counts,
          parkedWholeReads: this.counts.parkedWholeReads + 1,
          parkedWholeBytes: this.counts.parkedWholeBytes + stat.size
        }
      } catch {
        // Rotated/missing file: fall through to the ordinary scrape-covered
        // reconcile path, which will retry on the next poll.
      }
    }

    this.watched.set(terminalId, {
      file,
      mtimeMs: 0,
      size: 0,
      dev: 0,
      ino: 0,
      parse,
      acc: null,
      carry: EMPTY,
      edge: EMPTY,
      history: null,
      draining: false,
      drainTicks: 0,
      staleTicks: 0,
      staleReported: false
    })
    this.counts = { ...this.counts, freshWatches: this.counts.freshWatches + 1 }
    // This file has not proven anything yet — a fresh --session-id boot writes
    // nothing for seconds, and a restore rebinds to a file that may not exist.
    // The scrape covers the window LIVE ('awaiting': nothing saved, since the
    // window's turn lands in the file); reconcile() hands over if the file is
    // already there and readable.
    this.turns.setHistorySource(terminalId, 'awaiting')
    if (opts.deferInitial !== true) this.reconcile(terminalId)
    this.ensureTimer()
  }

  /**
   * Focus left this terminal's workspace (v5 A4). Do NOT stop watching:
   * work is whatever the session file says it is, and the file growing IS
   * the work. The watch stays live while bytes arrive and drains to a
   * suspended signature after DRAIN_TICKS quiet polls — automatically,
   * with no flag anyone can forget. A pin (in-flight dispatch), a live
   * subscriber, or a truthy holdOpen holds the watch open through the
   * longest quiet tool call.
   */
  release(terminalId: string): void {
    const watched = this.watched.get(terminalId)
    if (!watched) return
    this.watched.set(terminalId, { ...watched, draining: true, drainTicks: 0 })
  }

  /** In-flight dispatch: this terminal may not drain until unpin(). */
  pin(terminalId: string): void {
    this.pinned.add(terminalId)
  }

  /** Dispatch settled: the ordinary drain clock owns the terminal again. */
  unpin(terminalId: string): void {
    this.pinned.delete(terminalId)
    const watched = this.watched.get(terminalId)
    if (watched && watched.draining) {
      this.watched.set(terminalId, { ...watched, drainTicks: 0 })
    }
  }

  /**
   * A live viewer opened on this terminal (reference-counted): someone is
   * LOOKING, so the record may not drain out from under them — the same
   * treatment as a pin. The last unsubscribe re-arms the drain clock.
   *
   * Subscribing also ENSURES the watch exists (Sol round-2 #3): a drained
   * terminal resumes from its dormant signature, and a never-watched one is
   * started from hooks.resolveWatch when the hook can name a file. The
   * ensured watch is immediately released — the subscription itself is the
   * only thing holding it, so the last unsubscribe drains it on the
   * ordinary clock and a viewer who peeked at a parked terminal leaks
   * nothing.
   */
  /** How many remote readers are watching this terminal right now. */
  subscriberCount(terminalId: string): number {
    return this.subscribers.get(terminalId) ?? 0
  }

  subscribe(terminalId: string): void {
    this.subscribers.set(terminalId, (this.subscribers.get(terminalId) ?? 0) + 1)
    if (this.watched.has(terminalId)) return
    const dormant = this.dormant.get(terminalId)
    const spec = dormant ?? this.hooks.resolveWatch?.(terminalId)
    if (!spec) return
    this.watch(terminalId, spec.file, spec.parse, { deferInitial: true })
    this.release(terminalId)
  }

  unsubscribe(terminalId: string): void {
    const count = this.subscribers.get(terminalId) ?? 0
    // An abrupt double-unsubscribe (a stream erroring after its close handler
    // already ran) must not go negative and steal a later subscriber's hold.
    if (count === 0) return
    if (count > 1) {
      this.subscribers.set(terminalId, count - 1)
      return
    }
    this.subscribers.delete(terminalId)
    const watched = this.watched.get(terminalId)
    if (watched && watched.draining) {
      this.watched.set(terminalId, { ...watched, drainTicks: 0 })
    }
  }

  /** Workspace switch only: retain a verified signature for exact reattach. */
  suspend(terminalId: string): void {
    const watched = this.watched.get(terminalId)
    if (watched) {
      // The signature survives, and so does a STREAMING accumulator: its
      // state is derived records (bounded by conversation size), so keeping
      // it lets a dormant terminal whose file only GREW resume from the
      // saved byte offset instead of re-parsing the whole transcript (Sol
      // round-2 #4a). The retained-LINES fallback is different — it pins
      // every fed line, which a dormant map must not hold in memory — so a
      // non-streaming parser still drops its accumulator and pays one full
      // re-parse on reattach-then-growth, its own declared cost model.
      const streaming =
        (watched.parse as Partial<StreamingTurnParser>).createAccumulator !== undefined
      this.dormant.set(
        terminalId,
        streaming ? { ...watched } : { ...watched, acc: null, carry: EMPTY, edge: EMPTY }
      )
      // Its state is owed like any other: an agent is parked after every turn,
      // and a megabyte written each time would be more than its transcript.
      this.keep(terminalId, false)
    }
    this.stopWatching(terminalId)
  }

  /**
   * ATOMIC rebind onto a DIFFERENT session file — the rotation migration
   * (Sol round-2 #5). unwatch()+watch() is lifecycle teardown: it deletes
   * the pin count an open background dispatch still owns and the subscriber
   * count a live viewer still owns, and boots a watch whose drain state
   * forgot it was released — the dispatch loses its hold and the fresh
   * watch never drains (a per-agent polling leak). rebind swaps ONLY the
   * binding: file, parser, accumulator and offsets start over (a full parse
   * of the NEW file is correct — the old offsets mean nothing there), while
   * pins, subscribers, and the draining fact survive untouched; the drain
   * and stale clocks restart at zero for the fresh binding generation.
   */
  rebind(
    terminalId: string,
    file: string,
    parse: SessionTurnParser,
    opts: SessionWatchOptions = {}
  ): void {
    const live = this.watched.get(terminalId)
    // ALREADY THE BINDING: watch() would drop a draining dispatch's pin
    // here just as surely as a real rotation would (a Codex backtrack is
    // picked up by BOTH this and the quiet-pane watcher, and the sweep too).
    if (live && live.file === file && live.parse === parse) {
      if (opts.deferInitial !== true) this.reconcile(terminalId)
      return
    }
    const prior = live ?? this.dormant.get(terminalId)
    this.dormant.delete(terminalId)
    this.watched.set(terminalId, {
      file,
      mtimeMs: 0,
      size: 0,
      dev: 0,
      ino: 0,
      parse,
      acc: null,
      carry: EMPTY,
      edge: EMPTY,
      history: null,
      draining: prior?.draining ?? false,
      drainTicks: 0,
      staleTicks: 0,
      staleReported: false
    })
    this.counts = { ...this.counts, rebinds: this.counts.rebinds + 1 }
    // THE LEDGER CONTINUES ACROSS THIS SEAM. A rotation is the same
    // conversation in a new file, and a compact's successor shares no turn
    // with what came before it — so without this, the first reconcile of the
    // successor cannot anchor its run and replaces the entire history with it
    // (a restored 613 becomes 1 on the owner's next compact). The licence is
    // issued HERE, against THIS file, because this is the only place the join
    // has been proven: see TurnTracker.declareRotation for the chain of
    // evidence behind it, and note it is only ever this one call site.
    this.turns.declareRotation(terminalId, file)
    // The successor has not proven itself yet — exactly like watch(), the
    // scrape covers the window, live only, until the first reconcile lands.
    this.turns.setHistorySource(terminalId, 'awaiting')
    if (opts.deferInitial !== true) this.reconcile(terminalId)
    this.ensureTimer()
  }

  /**
   * A hosted agent (harness-catalog · hosted) whose transcript the HOST opens:
   * its session id is the host's own, so no watch spec exists at spawn. The
   * boot window is covered by the scrape, live only, exactly as an unproven
   * file is — nothing of it may be saved, since the host's file will carry the
   * turn (and the host's own `queued:` line once rested a card on DONE with
   * itself as the reply — owner, 2026-12-11). Bounded by the same grace: a
   * host that never writes a transcript falls back to the scrape.
   */
  awaitHosted(terminalId: string): void {
    if (this.watched.has(terminalId)) return
    this.turns.setHistorySource(terminalId, 'awaiting')
  }

  /**
   * Has this terminal's observer actually MATERIALIZED — a reconcile that
   * landed, not merely a path someone computed? Observer probation
   * (dispatch acceptance, Sol r3): a watch whose file never appeared has a
   * null history and is indistinguishable from a wrong session ref, so the
   * sweep interrupts rather than waiting the full stale window.
   */
  isVerified(terminalId: string): boolean {
    const watched = this.watched.get(terminalId)
    return watched !== undefined && watched.history !== null
  }

  /**
   * Prove the observer NOW, for the dispatch probation, before it interrupts.
   *
   * isVerified() answers from whatever the last poll saw, and the probation
   * used to take a null as final: an ask was interrupted while its agent
   * answered (2026-11-03/04 — a watch at a stale-cwd path, and fresh recruits
   * whose transcripts were on disk from the first second). Here the watch is
   * installed on the file the spec names TODAY — replacing one that pointed
   * elsewhere; pins and subscribers survive — and reconciled on the spot. A file that does not exist still answers false: a permanently
   * wrong session ref is what the probation exists to catch.
   */
  verifyNow(terminalId: string, file: string, parse: SessionTurnParser): boolean {
    const live = this.watched.get(terminalId)
    if (live && live.file === file && live.history !== null) return true
    if (live && live.file === file && live.parse === parse) {
      this.reconcile(terminalId)
      return this.isVerified(terminalId)
    }
    // A fresh watch, never rebind: rebind declares a ROTATION (the ledger
    // continues across the seam), and a watch that never read a byte has no
    // seam to continue. Pins and subscribers live outside the entry and stay;
    // the drain state is carried over, or a background watch would poll on
    // forever after its dispatch unpins.
    this.watch(terminalId, file, parse)
    if (live?.draining === true) this.release(terminalId)
    return this.isVerified(terminalId)
  }

  /** Take in what a watched file holds this moment, between two polls. Nothing for a file nobody watches. */
  readNow(terminalId: string): void {
    if (this.watched.has(terminalId)) this.reconcile(terminalId)
  }

  /** Permanent/rebind release: no dormant context may survive it. */
  unwatch(terminalId: string): void {
    // In memory, that is. An agent put to sleep is unwatched and wakes on the
    // same file: what was made of it is kept for that, written while it is known.
    this.keep(terminalId, true)
    this.dormant.delete(terminalId)
    this.pinned.delete(terminalId)
    this.subscribers.delete(terminalId)
    this.stopWatching(terminalId)
  }

  private stopWatching(terminalId: string): void {
    this.watched.delete(terminalId)
    this.turns.setHistorySource(terminalId, 'scrape')
    if (this.watched.size === 0 && this.timer !== null) {
      clearInterval(this.timer)
      this.timer = null
    }
  }

  dispose(): void {
    if (this.timer !== null) clearInterval(this.timer)
    this.timer = null
    // A daemon about to stop: the next one goes on from what is written here.
    this.kept?.flush()
    this.kept?.stop()
    // Nothing is reconciling any more, so nothing may stay off the scrape.
    for (const terminalId of this.watched.keys()) {
      this.turns.setHistorySource(terminalId, 'scrape')
    }
    this.watched.clear()
    this.dormant.clear()
    this.pinned.clear()
    this.subscribers.clear()
  }

  private ensureTimer(): void {
    if (this.timer !== null) return
    this.timer = setInterval(() => this.tick(), this.pollMs)
    this.timer.unref?.()
  }

  private tick(): void {
    for (const terminalId of [...this.watched.keys()]) this.reconcile(terminalId)
  }

  /**
   * Anything with positive evidence of interest: no drain while it holds.
   * `quietTicks` is how many consecutive polls the file has gone without
   * byte growth — a STATUS hold (holdOpen) is only believed while that
   * count is under HOLD_TRUST_TICKS, because a claim of work that writes
   * nothing for a minute is a stuck feed, not a turn (Sol round-2 #6).
   * Pins, subscribers and the FIRST-PARTY holdFact hold regardless: they
   * are owned facts with owned lifecycles, not third-party claims. Note a
   * hard-held quiet terminal still runs its STALE clock — holding a watch
   * open is not vouching for the file it watches, so rotation recovery
   * (fireStaleIfDue via hooks.isInTurn) reaches a silently-rotated file
   * even when the status feed is absent.
   */
  private held(terminalId: string, quietTicks: number): boolean {
    if (this.pinned.has(terminalId)) return true
    if ((this.subscribers.get(terminalId) ?? 0) > 0) return true
    if (this.hooks.holdFact?.(terminalId) === true) return true
    if (quietTicks >= HOLD_TRUST_TICKS) return false
    return this.hooks.holdOpen?.(terminalId) === true
  }

  /**
   * A poll where a draining terminal's file did not GROW. Measured in bytes,
   * never mtime — `claude --resume` touches the file it opens without
   * appending, and a touch that reset this clock would hold a dead session
   * watched forever. When the window closes and nothing holds the terminal
   * (pin, subscriber, holdOpen), it drains: suspend, keeping the verified
   * signature so the next watch() costs zero bytes. Holds do not reset the
   * count — the drain fires on the first quiet tick after the hold clears.
   */
  private noteDrainQuiet(terminalId: string, watched: WatchedFile): void {
    if (!watched.draining) return
    const drainTicks = watched.drainTicks + 1
    if (drainTicks < DRAIN_TICKS || this.held(terminalId, drainTicks)) {
      this.watched.set(terminalId, { ...watched, drainTicks })
      return
    }
    this.suspend(terminalId)
  }

  /** Stale clock (fix 6): quiet/touch polls advance it; growth/shrink reset. */
  private noteStaleQuiet(terminalId: string): void {
    const watched = this.watched.get(terminalId)
    // Only a file that has successfully reconciled at least once can go
    // stale — before that, "no growth" describes a file that never started.
    if (!watched || watched.history === null) return
    this.watched.set(terminalId, { ...watched, staleTicks: watched.staleTicks + 1 })
    this.fireStaleIfDue(terminalId)
  }

  private fireStaleIfDue(terminalId: string): void {
    const watched = this.watched.get(terminalId)
    if (!watched || watched.history === null || watched.staleTicks < STALE_TICKS) return
    // One report per EVIDENCE, not per window: an already-reported watch
    // whose stat never moved again is the same stuck picture, and re-probing
    // it every window forever is exactly the rotation-scan churn Sol's #6
    // names. Any stat delta (reconcile clears the flag) or a fresh binding
    // generation (watch/rebind installs a fresh entry) re-arms the report.
    if (watched.staleReported) return
    if (this.hooks.isInTurn?.(terminalId) !== true) return
    // Reset BEFORE the handler: onStale may rebind this terminal onto a
    // different file (watch() installs a fresh entry) and nothing here may
    // write over it afterwards.
    this.watched.set(terminalId, { ...watched, staleTicks: 0, staleReported: true })
    this.hooks.onStale?.(terminalId)
  }

  /** Exact byte span [start, end) of a file, via positioned reads. */
  private readSpan(file: string, start: number, end: number): Buffer {
    const fd = openSync(file, 'r')
    try {
      const length = end - start
      const buffer = Buffer.alloc(length)
      let read = 0
      while (read < length) {
        const n = readSync(fd, buffer, read, length - read, start + read)
        if (n === 0) break
        read += n
      }
      return read === length ? buffer : buffer.subarray(0, read)
    } finally {
      closeSync(fd)
    }
  }

  private reconcile(terminalId: string): void {
    const watched = this.watched.get(terminalId)
    if (!watched) return
    let base: ReadBase | null = null
    try {
      const stat = statSync(watched.file)
      // Same inode as the last successful reconcile: sizes are comparable and
      // an appended span is resumable. A dev/ino change is a rotation — the
      // offsets mean nothing on the new file.
      const known =
        watched.history !== null && stat.dev === watched.dev && stat.ino === watched.ino
      if (known && stat.mtimeMs === watched.mtimeMs && stat.size === watched.size) {
        // Drain accounting first: the quiet hook may settle a dispatch whose
        // endWork unpins this very entry, and that reset must not be
        // clobbered by a stale copy taken before the callback ran.
        this.noteDrainQuiet(terminalId, watched)
        this.noteStaleQuiet(terminalId)
        this.hooks.onQuiet?.(terminalId)
        return
      }
      // AS LONG AS IT WAS, WITH ANOTHER TIME ON IT: touched, or written over.
      // A stat cannot tell the two apart, and this used to read the file from
      // its first byte for either: 207 ms of this thread at every touch of a
      // transcript of 84 MiB (measured 2026-12-26), and `claude --resume`
      // touches the file it opens. What the last read found at its end does
      // tell them apart: still there, the file holds nothing that was not
      // read (0.04 ms). Only its time is taken, and the clocks run as they do
      // for any look that found no more bytes.
      if (known && watched.acc !== null && stat.size === watched.size && this.endStands(watched)) {
        this.counts = { ...this.counts, touches: this.counts.touches + 1 }
        this.watched.set(terminalId, {
          ...watched,
          mtimeMs: stat.mtimeMs,
          drainTicks: watched.drainTicks + 1,
          staleTicks: watched.staleTicks + 1,
          staleReported: false
        })
        this.settle(terminalId)
        return
      }
      // Growth resumes the accumulator over the appended span only, and so
      // does a read that has an accumulator to go on from (baseOf): both
      // after a look at where the last read ended. Everything else — shrink
      // (/rewind), a file that no longer ends as it was read, rotation, a
      // first contact with nothing kept of the file — resets and re-parses
      // whole: the one allowed O(S) path.
      const longer = known && watched.acc !== null && stat.size > watched.size
      base = this.baseOf(terminalId, watched, stat, longer)
      // Longer and gone on from. Longer and cut back first is a whole read.
      const grown = longer && base !== null
      const why = base === null ? whyWhole(watched, stat) : null
      const acc = base?.acc ?? accumulatorFor(watched.parse)
      const from = base?.from ?? 0
      // Feed only newline-terminated lines, a span at a time (feedSpans): a
      // whole re-parse costs O(S) in time, never one string of S bytes.
      const fed = feedSpans(
        (start, end) => this.readSpan(watched.file, start, end),
        from,
        stat.size,
        base?.carry ?? EMPTY,
        (lines) => acc.feed(lines)
      )
      const carry = fed.carry
      const edge = edgeAfter(base?.edge ?? EMPTY, fed.edge)
      this.count(grown ? 'grown' : why ?? 'resumed', fed.at - from, from)
      // GROWTH hands downstream the DELTA, not the whole history (Sol r4 P1:
      // an appended turn must cost O(appended) end to end — replaceHistory
      // re-maps, re-dedupes and re-schedules the complete array). Both sides
      // are feature-checked: a retained-lines accumulator has no takeDelta,
      // and the tracker seam may be absent — either absence falls back to
      // full replacement. Shrink, rotation, rebind and first contact stay on
      // replaceHistory BY DESIGN: they are the invalidation paths.
      const applyDelta = (this.turns as DeltaCapableTracker).applyHistoryDelta
      if (grown && acc.takeDelta !== undefined && typeof applyDelta === 'function') {
        // Drain the take: a combined change (an emitted tail rewritten AND
        // new records queued behind it) arrives as two deltas — the 'tail'
        // rewrite first, then the 'append' — so every delta lands on a
        // consumer history of exactly the matching shape. Bounded: a 'tail'
        // take syncs the tail cursor, so the loop runs at most twice.
        for (;;) {
          const delta = acc.takeDelta()
          // The file travels with the delta so a fallback to the full
          // reconcile behaves identically to a direct one — including the
          // rotation licence, which is keyed to the successor transcript.
          applyDelta.call(this.turns, terminalId, delta, () => acc.records(), {
            sessionFile: watched.file
          })
          if (delta.kind !== 'tail') break
        }
      } else {
        // The file is named so the tracker can tell a run reconciled from the
        // transcript a rotation just moved us onto from any other run — that
        // is what lets a compact CONTINUE the ledger instead of replacing it
        // (TurnTracker.declareRotation).
        this.turns.replaceHistory(terminalId, acc.records(), { sessionFile: watched.file })
        // replaceHistory just delivered the full state, so the delta cursor
        // is drained to match — the NEXT growth emits O(delta) instead of
        // re-emitting anything the tracker already holds.
        if (acc.takeDelta !== undefined) {
          while (acc.takeDelta().kind === 'tail') {
            // partial advance — keep taking until the cursor is synced
          }
        }
      }
      const moved = !known || stat.size !== watched.size
      this.watched.set(terminalId, {
        ...watched,
        mtimeMs: stat.mtimeMs,
        // As far as the reads got: all of it, unless the file shrank under them.
        size: fed.at,
        dev: stat.dev,
        ino: stat.ino,
        acc,
        carry,
        edge,
        history: this.turns.history(terminalId),
        // A shrink is movement too — a /rewind means the agent is writing.
        drainTicks: moved ? 0 : watched.drainTicks + 1,
        staleTicks: moved ? 0 : watched.staleTicks + 1,
        // ANY stat delta reached this branch — growth, shrink, rotation, or
        // a bare mtime touch — which is new evidence: a suppressed stale
        // report may fire again if the stall persists past it.
        staleReported: false
      })
      // Read and parsed: the file is real and is now the durable record, so
      // the tracker can stop writing history for this terminal. Deliberately
      // NOT conditional on records.length — a session file that exists but
      // holds no turns yet is still the thing the next turn lands in, and the
      // reconcile that brings it will replace whatever is here anyway.
      this.turns.setHistorySource(terminalId, 'file')
      this.keep(terminalId, false)
      this.settle(terminalId)
    } catch (error) {
      // Session file not written yet (fresh --session-id boot) — keep polling,
      // and leave the terminal on the scrape so the turns it takes meanwhile
      // are still recorded. ANY OTHER failure is said, once per terminal and
      // message: swallowed, it left an observer unverified forever and the
      // dispatch sweep interrupting asks with no trace of why (2026-11-03).
      if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') this.reportFailure(terminalId, error)
      // What the tracker was never handed may have been fed part of this
      // read: the next poll starts from the file's first byte instead.
      if (base !== null && watched.history === null) {
        if (base.kept) this.kept?.forget(terminalId)
        if (this.watched.get(terminalId) === watched) {
          this.watched.set(terminalId, { ...watched, acc: null, carry: EMPTY, edge: EMPTY })
        }
      }
    }
  }

  /**
   * What a read of `watched` goes on from, or null for a read from the file's
   * first byte. Growth of a file the tracker holds the records of; an
   * accumulator it was not handed the records of (watch(), a parked file); or,
   * with nothing of the file in memory at all, what an earlier daemon kept of
   * it. The last two are gone on from as growth is and delivered whole, as a
   * first read is.
   */
  private baseOf(terminalId: string, watched: WatchedFile, stat: FileSight, grown: boolean): ReadBase | null {
    if (watched.acc !== null) {
      const parked = watched.history === null && goesOn(watched, stat)
      if (!grown && !parked) return null
      // No shorter is not the same file still: one cut back and written on
      // past its old length (a /rewind and a longer prompt, inside one poll)
      // has other words where this would begin.
      if (!this.endStands(watched)) return null
      return { acc: watched.acc, from: watched.size, carry: watched.carry, edge: watched.edge, kept: false }
    }
    const resume = (watched.parse as Partial<StreamingTurnParser>).resumeAccumulator
    if (watched.history !== null || this.kept === null || resume === undefined) return null
    const kept = this.kept.read(terminalId, watched.file, (held) => goesOn(held, stat), resume)
    return kept === null ? null : { acc: kept.acc, from: kept.offset, carry: EMPTY, edge: kept.edge, kept: true }
  }

  /**
   * Whether the file still holds, where the last read of it ended, what that
   * read found there: the end of what the accumulator was fed (edge) and the
   * line begun after it (carry). A few hundred bytes, read beside the stat.
   * The same rule the kept store reads a state back by (kept-sync.ts), and
   * the other kept reads of a transcript (file-mark.ts). A file written over
   * somewhere before that, to the same length, is not seen: growth never saw
   * that either.
   */
  private endStands(watched: WatchedFile): boolean {
    const read = watched.carry.length === 0 ? watched.edge : Buffer.concat([watched.edge, watched.carry])
    if (read.length === 0) return true
    return this.readSpan(watched.file, watched.size - read.length, watched.size).equals(read)
  }

  /**
   * After a look that found something: a drain can come due on it (an mtime
   * that moves while the size stands still is a touch, not work, and must not
   * watch forever), and so can a stale report.
   */
  private settle(terminalId: string): void {
    const updated = this.watched.get(terminalId)
    if (
      updated?.draining &&
      updated.drainTicks >= DRAIN_TICKS &&
      !this.held(terminalId, updated.drainTicks)
    ) {
      this.suspend(terminalId)
    }
    this.fireStaleIfDue(terminalId)
  }

  /** What is made of a terminal's file is to be kept: soon, or `now` (kept-sync.ts). */
  private keep(terminalId: string, now: boolean): void {
    if (this.kept === null) return
    const held = this.watched.get(terminalId) ?? this.dormant.get(terminalId)
    if (held?.acc?.state === undefined) return
    this.kept.changed(terminalId, () => this.snapshotOf(terminalId), now)
  }

  /** What the next daemon needs to go on from a terminal's file, or null when this one holds no such thing. */
  private snapshotOf(terminalId: string): KeptSyncSnapshot | null {
    const held = this.watched.get(terminalId) ?? this.dormant.get(terminalId)
    const acc = held?.acc ?? null
    if (held === undefined || held.history === null || acc === null || acc.state === undefined) return null
    return {
      file: held.file,
      dev: held.dev,
      ino: held.ino,
      size: held.size,
      mtimeMs: held.mtimeMs,
      // The carry is a line still being written: the next daemon reads it again, whole.
      offset: held.size - held.carry.length,
      edge: held.edge,
      state: acc.state()
    }
  }

  /**
   * One read of `bytes` from `from`, counted by what it went on from, or by why it went on
   * from nothing. A whole read or growth of no bytes is not one.
   */
  private count(kind: 'grown' | 'resumed' | WholeReadWhy, bytes: number, from: number): void {
    const counts = this.counts
    if (kind === 'resumed') {
      this.counts = {
        ...counts,
        resumedReads: counts.resumedReads + 1,
        resumedBytes: counts.resumedBytes + bytes,
        resumedSkippedBytes: counts.resumedSkippedBytes + from
      }
      return
    }
    if (bytes <= 0) return
    if (kind === 'grown') {
      this.counts = { ...counts, grownReads: counts.grownReads + 1, grownBytes: counts.grownBytes + bytes }
      return
    }
    this.counts = {
      ...counts,
      wholeReads: counts.wholeReads + 1,
      wholeReadBytes: counts.wholeReadBytes + bytes,
      wholeWhy: { ...counts.wholeWhy, [kind]: counts.wholeWhy[kind] + 1 }
    }
  }

  private readonly reported = new Map<string, string>()

  private reportFailure(terminalId: string, error: unknown): void {
    const message = error instanceof Error ? error.message : String(error)
    if (this.reported.get(terminalId) === message) return
    this.reported.set(terminalId, message)
    console.error(`[session-sync] ${terminalId}: reconcile failed — ${message}`)
  }
}

/**
 * The parser's resumable form when it declares one (StreamingTurnParser —
 * Claude's parseSessionTurns does); otherwise a retained-lines fallback:
 * reads stay O(Δ), but records() re-runs the parser over everything fed —
 * the harness's own cost model, unchanged from the pre-incremental world.
 */
function accumulatorFor(parse: SessionTurnParser): SessionTurnAccumulator {
  const streaming = (parse as Partial<StreamingTurnParser>).createAccumulator
  if (streaming !== undefined) return streaming()
  let lines: string[] = []
  return {
    feed(next: string[]): void {
      lines = [...lines, ...next]
    },
    records(): TurnRecord[] {
      return parse(lines)
    }
  }
}
