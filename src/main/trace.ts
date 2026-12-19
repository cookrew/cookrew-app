// Trace reader (note trace-sourced-context-final): serves identity-keyed
// TraceBlock windows straight from the agent-owned session files. Memory
// cache only — NO new store. I/O is WINDOWED and ASYNC per the lazy
// contract: the first fetch streams the file in chunks, subsequent fetches
// read ONLY the appended bytes (a shrink — /rewind truncation — resets).

import { existsSync } from 'node:fs'
import { open, stat } from 'node:fs/promises'
import type { TerminalNodeData } from '../shared/model'
import { restorePointIndex } from '../shared/model'
import {
  TraceBlock,
  TraceBoundaryMarker,
  TraceIndexEntry,
  TraceIndexRequest,
  TracePage,
  TracePageRequest,
  pageTraceBlocks,
  traceIndexOf,
  type ClaudeTraceAccumulator,
  type TraceBlockAccumulator
} from '../shared/trace-blocks'
import { locateClaudeSessionFile } from './claude-fork'
import { sessionChain } from './session-lineage-walk'
import { reachableLineage } from './lineage-spill'
import { isClaudeCommand } from '../shared/claude-fork'
import { rolloutIdFromRolloutPath } from './codex-bind'
import { codexBaseChain } from './codex-lineage'
import { harnessHas } from './harness-features'
import { HARNESS_BY_ID, harnessFor, type HarnessId, type HarnessWatchOptions, type TurnFinality } from './harness'
import type { SessionTurnParser } from './session-sync'
import type { TurnRecord } from '../shared/turn'
import type { WorkspaceStore } from './store'

export type TraceSource = TraceKind | null

/** Which parser a transcript is read with. */
export type TraceKind = HarnessId

/**
 * ONE FILE, parsed — the seam the one-stream reader walks a lineage through
 * (design: docs/site/one-stream-2026-09-07.html, phase T1).
 *
 * `bytesRead` is the offset the blocks were derived from, so a caller can key
 * its own derived index by (file, offset) and extend it on append exactly the
 * way this cache extends the blocks. It is published rather than re-stat'd
 * because the two must agree: an index built from bytes the cache has not
 * ingested would be an index of a file nobody read.
 */
export interface TraceDocument {
  blocks: TraceBlock[]
  markers: TraceBoundaryMarker[]
  bytesRead: number
  /**
   * How many bytes of this file the LAST block spans — from the line its
   * opening record sits on, to EOF (T5 QA 2026-09-07).
   *
   * The finality read's window (stream-finality.ts). Absent for a document
   * with no block, for a non-Claude parser, and when the span would exceed
   * TAIL_BLOCK_SPAN_CAP — beyond that the honest answer is "unknown", which
   * reads as OPEN rather than as a multi-megabyte read on every poll.
   */
  tailBlockBytes?: number
}

/** A session file + the harness's turn parser, for SessionTurnSync.watch. */
export interface SessionWatchSpec {
  file: string
  parse: SessionTurnParser
  /**
   * The harness's declared closure story (see TurnFinality): 'native' and
   * 'structural' can prove a tail record final, 'boundary' only ever finalizes a record
   * when the NEXT one arrives — which a background dispatch never sends, so
   * dispatch acceptance refuses 'boundary' file targets (A2 precondition).
   */
  finality: TurnFinality
}

export interface TraceReaderOptions {
  /** Overrides for tests. */
  projectsDir?: string
  codexSessionsDir?: string
  piSessionsRoot?: string
  piAgentDir?: string
  /** Per-node overrides for confined served Pi sessions. */
  piSessionsRootFor?: (node: TerminalNodeData) => string | undefined
  piAgentDirFor?: (node: TerminalNodeData) => string | undefined
}

const READ_CHUNK_BYTES = 256 * 1024

/** M8: cap on per-file memoized trace state (block cache + segmentMemo). */
const TRACE_FILE_MEMO_CAP = 128

/**
 * M8b: byte budget across cached files. A CacheEntry used to retain the
 * LINES of the whole file, so its heap cost scaled with FILE bytes — and
 * session files run to 90MB. Since 2026-10-30 it keeps the parsed blocks and
 * counts only (measured: 64 MB of heap for 1.5 GB of the owner's twelve
 * largest transcripts, 2,102 MB before), so this budget is now generous. A count cap alone let a reader who
 * browsed a dozen heavyweight transcripts pin gigabytes that nothing
 * released: the "application memory" exhaustion. bytesRead is the honest
 * proxy for what an entry retains.
 */
const TRACE_MEMO_BYTE_BUDGET = 256 * 1024 * 1024
/**
 * The newest entries always survive the budget. NOTE the honest bound: this
 * floor is unconditional, so worst-case retention is
 * max(TRACE_MEMO_BYTE_BUDGET, keepNewest × largest file) of FILE bytes —
 * and heap is a multiple of that (the lines plus the blocks derived from
 * them). Measured on this machine the eight largest session files are 736MB
 * TOGETHER, so a floor of 8 quietly licensed a gigabyte the budget could not
 * touch. Three is the floor now: the residency pin, not this number, is what
 * keeps a polled file from being evicted underneath the poll.
 * The budget binds in the typical case; the floor exists because evicting a
 * live polled file would turn every rail tick into a full re-read of the
 * biggest file on the machine, the exact O(n²) this cache prevents.
 */
const TRACE_MEMO_KEEP_NEWEST = 3
/**
 * The anti-thrash guard. Round-robin polling is precisely anti-LRU: with a
 * polled set over budget, reading f0 evicts f1..fk — the files the SAME
 * tick is about to poll — and every poll becomes a full re-read (measured
 * in review: 20×30MB files, 100 full reads in 5 ticks, zero cache hits).
 * An entry touched within this window is not an eviction candidate; the
 * budget goes soft (an overrun) instead of converting into main-process
 * stalls, and browsed-then-abandoned transcripts still age out.
 *
 * Kept ABOVE the slowest poll that depends on it — PUSH_BACKSTOP_MS in
 * use-latest-checkpoint.ts is 10s, and a pin equal to the poll expires the
 * instant before the poll needs it. Move one, move the other.
 */
const TRACE_MEMO_MIN_RESIDENCY_MS = 15_000

/**
 * The most latestCheckpoint ever reads from a transcript's end. A turn longer
 * than this keeps the card on the previous finished turn until it ends.
 */
export const LATEST_TAIL_CAP_BYTES = 4 * 1024 * 1024

export interface MemoEvictionPolicy {
  maxCount: number
  maxBytes: number
  keepNewest: number
}

/**
 * Evict oldest-first (Map insertion order is the recency order — setters
 * refresh by delete+set) until the map fits both the count cap and the byte
 * budget, but never below keepNewest entries and never past a pinned entry:
 * order IS recency, so a pinned oldest means everything newer is pinned
 * harder — stop and accept the overrun. Pure — unit-tested.
 */
export function evictOverBudget<V>(
  map: Map<string, V>,
  sizeOf: (value: V) => number,
  policy: MemoEvictionPolicy,
  pinned?: (value: V) => boolean
): void {
  let total = 0
  for (const value of map.values()) total += sizeOf(value)
  while (
    (map.size > policy.maxCount || total > policy.maxBytes) &&
    map.size > policy.keepNewest
  ) {
    const oldest = map.keys().next()
    if (oldest.done === true) break
    const value = map.get(oldest.value) as V
    if (pinned?.(value) === true) break
    total -= sizeOf(value)
    map.delete(oldest.value)
  }
}

/**
 * Read [start, start+length) and hand over COMPLETE LINES as they arrive,
 * returning the trailing partial line as bytes.
 *
 * The window used to be materialised whole and then split: for a 90MB
 * session file that is the file as chunks, again as one concatenated Buffer,
 * again concatenated with the carry, again as one ~90MB string, and finally
 * as the split array — four copies alive at once. Measured on a 90MB file:
 * a 509MB peak becomes 307MB, and on this machine's 120MB worst case 651MB
 * becomes 362MB, for ONE cold read, several of which run while a canvas warms up. That is
 * the spike that ends in "your system has run out of application memory",
 * and it is spent before a single byte is retained.
 *
 * Chunk-at-a-time costs one 256KB buffer plus the carry, whatever the file's
 * size. The carry stays BYTES so a multibyte character never tears across a
 * chunk boundary — the property the old single toString() got for free (0x0A
 * cannot occur inside a UTF-8 multibyte sequence, so cutting at a newline
 * never cuts a character). The returned remainder is safe to RETAIN: it is a
 * fresh exact-size copy, never a subarray that would pin its 256KB parent
 * inside a long-lived cache entry. A zero-length window returns the seed
 * untouched, which is a no-op by the same no-newline-in-a-remainder invariant.
 */
async function readLines(
  file: string,
  start: number,
  length: number,
  seed: Buffer,
  push: (line: string) => void
): Promise<Buffer> {
  const handle = await open(file, 'r')
  try {
    // The carry is a LIST, and only the chunk is searched. Concatenating the
    // accumulated carry per chunk is O(line²): measured, one unbroken 80MB
    // line cost 3.1GB and 10s — a worse spike than the one this function
    // exists to remove. Searching the chunk alone is sound because a carry
    // never contains 0x0A (it is by definition the bytes AFTER a newline),
    // so the last newline of carry+chunk is always the chunk's own.
    let carry: Buffer[] = seed.length > 0 ? [seed] : []
    let carryBytes = seed.length
    let position = start
    let remaining = length
    while (remaining > 0) {
      const size = Math.min(READ_CHUNK_BYTES, remaining)
      const buffer = Buffer.alloc(size)
      const { bytesRead } = await handle.read(buffer, 0, size, position)
      if (bytesRead === 0) break
      position += bytesRead
      remaining -= bytesRead
      const chunk = buffer.subarray(0, bytesRead)
      const lastNewline = chunk.lastIndexOf(0x0a)
      if (lastNewline === -1) {
        // The whole chunk is carry; holding it pins nothing extra.
        carry.push(chunk)
        carryBytes += bytesRead
        continue
      }
      const head = chunk.subarray(0, lastNewline + 1)
      const complete =
        carryBytes > 0 ? Buffer.concat([...carry, head], carryBytes + head.length) : head
      for (const line of complete.toString('utf8').split('\n')) {
        if (line.length > 0) push(line)
      }
      // COPIED, never a subarray: a retained tail that pointed into its
      // 256KB parent would pin the whole chunk inside a cache entry.
      const tail = chunk.subarray(lastNewline + 1)
      carry = tail.length > 0 ? [Buffer.from(tail)] : []
      carryBytes = tail.length
    }
    return Buffer.concat(carry, carryBytes)
  } finally {
    await handle.close()
  }
}

interface CacheEntry {
  file: string
  /** Bytes consumed from the file (complete + partial lines). */
  bytesRead: number
  /** Last read or ingest — the min-residency eviction pin reads this. */
  touchedAt: number
  /** Trailing partial line, kept as BYTES so multibyte chars never tear. */
  remainder: Buffer
  /**
   * Lines fed so far — the numbering the parser's blockLines() runs on.
   *
   * The entry used to retain every line of the file here, only so the last
   * block's span could be summed backwards. With the canvas polling each card
   * inside the residency pin nothing was ever evicted, and on 2026-10-30 the
   * main process held about 2.5 GB of raw JSONL lines five minutes after boot
   * and died at its heap ceiling. The parser resumes from its own state, so
   * the lines themselves are never needed again.
   */
  lineCount: number
  /** Bytes of the complete lines from the LAST block's opener on — see
   *  tailLineBytesAfter. Claude only; undefined with no block. */
  tailLineBytes?: number
  blocks: TraceBlock[]
  compactMarkers: TraceBoundaryMarker[]
  /** The continuation ancestry used to build this parser. A base file can
   * arrive after the child header, so this is part of the cache key. */
  lineageKey: string
  /**
   * The parser, mid-fold (perf, 2026-10-04). An append feeds it the new lines
   * ALONE; `blocks` above is what it has accumulated. This is what turned
   * "incremental I/O, not incremental parse" into incremental both: the three
   * parsers were already resumable accumulators (Codex and Pi by design,
   * Claude since this change), and re-running them from line one on every
   * append was the main-thread cost a live 20 MB transcript paid per poll.
   */
  parser: TraceBlockAccumulator
  /** The last block's own byte span, computed once per ingest — see
   *  TraceDocument.tailBlockBytes. */
  tailBlockBytes?: number
}

export class TraceReader {
  /** Keyed by FILE path (H6): the pager and the lineage/segment reader share
   *  one incremental cache, so boundaryMarkers never re-reads a file the
   *  pager already ingested. */
  private cache = new Map<string, CacheEntry>()
  /** Concurrent index/marker/page calls for one file share one stat/read/parse. */
  private blockReads = new Map<string, Promise<TraceBlock[]>>()
  /** Derived index memo, keyed by the blocks ARRAY IDENTITY — trace growth
   *  produces a fresh array (blocksOf re-ingests), invalidating for free. */
  private indexCache = new Map<
    string,
    { blocks: TraceBlock[]; entries: TraceIndexEntry[]; bytesRead: number }
  >()
  /**
   * T1 latest-checkpoint cache, stat-guarded. A canvas of mostly-idle agents
   * polls latestCheckpoint on every card each tick; without this, an idle
   * agent's unchanged file is re-opened, re-read and re-parsed every time. Keyed
   * by terminal id → the file's identity (path+size+mtime) it was computed from;
   * a matching stat returns the cached turn with NO open/read/parse, turning a
   * fleet poll tick from N reads into N cheap stats.
   */
  /** latestCheckpoint reads in flight, by terminal: concurrent asks share one. */
  private latestReads = new Map<string, Promise<{ prompt: string; reply: string; title?: string } | null>>()
  private latestCache = new Map<
    string,
    {
      file: string
      size: number
      mtimeMs: number
      value: { prompt: string; reply: string; title?: string } | null
    }
  >()

  constructor(
    private store: WorkspaceStore,
    private options: TraceReaderOptions = {}
  ) {}

  /**
   * Cheap identity+title listing over the WHOLE trace (fan/timeline full
   * range — T1..N including identities below the record cap). Derived from
   * the same cached block index the pager uses; lazy and re-derived only
   * when the trace grows.
   */
  async index(terminalId: string, request: TraceIndexRequest = {}): Promise<TraceIndexEntry[]> {
    const hit = this.store.nodeAcrossWorkspaces(terminalId)
    if (!hit || hit.node.kind !== 'terminal') return []
    const node = hit.node
    const transcript = this.transcriptOf(node)
    if (!transcript) return []
    const { file, kind } = transcript
    const blocks = await this.blocksOf(file, kind)
    // GROWTH IS A CHANGE IN BYTES, NOT IN ARRAY IDENTITY (2026-10-04). An
    // append now extends the cached block array in place — the resumable
    // parser's own array — so `memo.blocks === blocks` is true across a
    // growth and would have served the pre-append listing forever. The bytes
    // the blocks were derived from are the honest key; identity is kept as
    // the guard it always was against a reload handing back a new array.
    const bytesRead = this.cache.get(file)?.bytesRead ?? 0
    const memo = this.indexCache.get(terminalId)
    const fresh = memo !== undefined && memo.blocks === blocks && memo.bytesRead === bytesRead
    const entries = fresh ? memo.entries : traceIndexOf(blocks)
    // cappedSet, not a bare set: this map held blocks for every terminal
    // ever indexed and was the one memo M8 forgot to bound.
    if (!fresh) {
      TraceReader.cappedSet(this.indexCache, terminalId, { blocks, entries, bytesRead })
    }
    const afterIndex = request.afterIndex
    return afterIndex === undefined ? entries : entries.filter((entry) => entry.index > afterIndex)
  }

  /**
   * Checkpoint identities (ordinal + stable message id) for the CURRENT session
   * file. The rail, rewind picker, and executor all operate in this coordinate
   * space. Pre-clear / pre-rewind endpoints are exposed via a separate lineage
   * expansion (not mixed into the main timeline) so indices never drift.
   *
   * `includeLineage` is that expansion's supply side, OPT-IN because segments
   * share index numbers (every file counts its own T1..Tn): the union is only
   * safe for a caller that disambiguates by sessionId, which today is the
   * restore executor resolving a rewind INTO an earlier segment. Earlier
   * segments come first (oldest first), each ref tagged with its segment.
   */
  async checkpointRefs(
    terminalId: string,
    options: { includeLineage?: boolean } = {}
  ): Promise<{ index: number; id: string; sessionId?: string }[]> {
    const hit = this.store.nodeAcrossWorkspaces(terminalId)
    if (!hit || hit.node.kind !== 'terminal') return []
    const node = hit.node
    const transcript = this.transcriptOf(node)
    if (!transcript) return []
    const { file, kind } = transcript
    const blocks = await this.blocksOf(file, kind)
    const current = blocks.map((b) => ({
      index: b.index,
      id: b.id,
      sessionId: node.claudeSessionId ?? undefined
    }))
    if (options.includeLineage !== true || !harnessHas('sessionLineage', node.command)) return current
    const segments = await this.lineageSegments(terminalId)
    const earlier = segments.flatMap((segment) =>
      segment.entries.flatMap((entry) =>
        entry.id ? [{ index: entry.index, id: entry.id, sessionId: segment.sessionId }] : []
      )
    )
    return [...earlier, ...current]
  }

  /**
   * The EARLIER segments of this node's session chain, oldest first — the
   * checkpoints an auto-compact rotation moved out of the current file.
   *
   * Derived from the transcripts' own declared predecessor edges
   * (session-lineage-walk.sessionChain), never from `node.sessionLineage` alone:
   * the array records what the app happened to witness, while every rotation
   * durably names its predecessor in the successor's head. A session nothing
   * declares is honestly absent — a shorter true history beats a guessed one.
   *
   * Each segment stays in its OWN T1..Tn coordinate space (mixing lineage
   * files into one numbering produced offset drift — see boundaryMarkers).
   * Reached on demand (an expansion tap, a cross-segment rewind), so a
   * many-MB predecessor is parsed only when someone actually looks, then
   * cached like any other file.
   */
  async lineageSegments(
    terminalId: string
  ): Promise<{ sessionId: string; count: number; entries: TraceIndexEntry[] }[]> {
    const hit = this.store.nodeAcrossWorkspaces(terminalId)
    if (!hit || hit.node.kind !== 'terminal') return []
    const node = hit.node
    if (!isClaudeCommand(node.command) || !node.claudeSessionId) return []
    const chain = await sessionChain(node.cwd, node.claudeSessionId, {
      projectsDir: this.options.projectsDir
    })
    const earlier = [
      // RECORDED ids the transcripts no longer declare, oldest first. A
      // declared edge is a fact and stays the primary source — but an id THIS
      // APP wrote down when it bound the session is a fact too, and it is the
      // only thing left when a /clear broke the edge or (2026-09-06) the old
      // 20-entry cap sliced the head off the chain. Node lineage ∪ spill, and
      // only ones whose transcript is actually on disk: an id with no file is
      // honestly absent rather than an empty segment nobody can open.
      ...this.recordedSegments(node, chain.map((step) => step.sessionId)),
      ...chain
    ].filter((step) => step.sessionId !== node.claudeSessionId)
    const segments: { sessionId: string; count: number; entries: TraceIndexEntry[] }[] = []
    for (const step of earlier) {
      const blocks = await this.blocksOf(step.file, 'claude')
      segments.push({
        sessionId: step.sessionId,
        count: blocks.length,
        entries: traceIndexOf(blocks)
      })
    }
    return segments
  }

  /**
   * Segments for ids this app recorded but no transcript declares — the
   * safety net under lineageSegments. Kept tiny and synchronous: an existsSync
   * per recorded id, only for ids the walk did not already produce.
   */
  private recordedSegments(
    node: TerminalNodeData,
    walked: readonly string[]
  ): { sessionId: string; file: string }[] {
    return reachableLineage(node.id, node)
      .filter((sessionId) => !walked.includes(sessionId))
      .map((sessionId) => ({
        sessionId,
        file: locateClaudeSessionFile(node.cwd, sessionId, this.options.projectsDir)
      }))
      .filter((step) => existsSync(step.file))
  }

  /**
   * Boundary markers for the main rail: ◆ compact (in the current session
   * file), ⇥ clear (at the start of a session file created by /clear), and
   * ⟲ rewind points (from the node's restoreStack). All coordinates are in the
   * CURRENT session file's checkpoint ordinal space so they line up with the
   * trace index the rail renders. Pre-clear endpoints are reached by expanding
   * a clear marker, not by mixing lineage files into the main rail (that
   * produced offset drift and a confusing duplicate timeline).
   */
  async boundaryMarkers(terminalId: string): Promise<TraceBoundaryMarker[]> {
    const hit = this.store.nodeAcrossWorkspaces(terminalId)
    if (!hit || hit.node.kind !== 'terminal') return []
    const node = hit.node

    // 1) compact markers from the CURRENT session file only.
    const claude = this.claudeFile(node)
    const markers: TraceBoundaryMarker[] = []
    if (claude) {
      const seg = await this.segmentOfFile(claude)
      markers.push(...seg.markers)
    }

    // 2) the SEGMENT BOUNDARY at the root of the current session file, when a
    // lineage predecessor exists and the file started fresh (first checkpoint
    // is T1, i.e. not a restore copy resuming mid-history). Two shapes:
    //  - a rotation-born file already carries claude's own ◆ compact at the
    //    root (step 1 parsed it) — attach the lineage pointer to THAT marker
    //    instead of standing a duplicate ⇥ clear beside it;
    //  - a /clear-born file has nothing in-file, so the ⇥ clear is emitted
    //    here as before.
    const currentSid = node.claudeSessionId
    const lineage = node.sessionLineage ?? []
    if (currentSid && lineage.length > 0) {
      const currentFile = locateClaudeSessionFile(node.cwd, currentSid, this.options.projectsDir)
      if (existsSync(currentFile)) {
        const seg = await this.segmentOfFile(currentFile)
        const firstCurrentIndex = seg.refs[0]?.index ?? 1
        if (firstCurrentIndex === 1) {
          const previousSid = lineage[lineage.length - 1]
          const rootCompactAt = markers.findIndex(
            (m) => m.kind === 'compact' && m.afterIndex === 0
          )
          if (rootCompactAt >= 0) {
            // New object, never a mutation: seg.markers are shared cache state.
            markers[rootCompactAt] = { ...markers[rootCompactAt], previousSessionId: previousSid }
          } else {
            markers.push({ kind: 'clear', afterIndex: 0, previousSessionId: previousSid })
          }
        }
      }
    }

    // 3) rewind markers: each restoreStack entry says "the agent was rewound
    // TO toIndex". Because we truncate the copy at that checkpoint, the rewind
    // point lives at toIndex in the CURRENT file's coordinate space (the copy
    // kept everything <= toIndex, then new turns appended after it). Skip
    // no-op rewinds that targeted the live checkpoint of their source file.
    const currentMax =
      claude
        ? (await this.segmentOfFile(claude)).refs.reduce((m, r) => Math.max(m, r.index), 0)
        : 0
    for (const point of node.restoreStack ?? []) {
      const toIndex = restorePointIndex(point)
      if (toIndex > 0 && toIndex < currentMax) {
        markers.push({ kind: 'rewind', afterIndex: toIndex, toIndex })
      }
    }

    return markers.sort((a, b) => a.afterIndex - b.afterIndex)
  }

  /** Per-file memo: refs/markers keyed by the blocks ARRAY IDENTITY — trace
   *  growth re-ingests (fresh array) and re-derives once; steady state and
   *  repeat calls within one poll are cache hits. */
  private segmentMemo = new Map<
    string,
    {
      blocks: TraceBlock[]
      refs: { index: number; id: string }[]
      markers: TraceBoundaryMarker[]
      bytesRead: number
    }
  >()

  /** M8: the per-file memo maps are insertion-order capped — otherwise they
   *  grew one entry per session file for the whole process lifetime. An
   *  evicted file just re-reads fully once on next access, then goes
   *  incremental again. */
  private static cappedSet<V>(map: Map<string, V>, key: string, value: V): void {
    if (map.has(key)) map.delete(key) // refresh recency
    map.set(key, value)
    evictOverBudget(map, () => 0, {
      maxCount: TRACE_FILE_MEMO_CAP,
      maxBytes: Infinity,
      keepNewest: 1
    })
  }

  /** M8b: the BLOCK cache is additionally byte-budgeted — see
   *  TRACE_MEMO_BYTE_BUDGET — with the min-residency pin against poll
   *  round-robins (see TRACE_MEMO_MIN_RESIDENCY_MS). */
  private static cappedSetSized(map: Map<string, CacheEntry>, key: string, value: CacheEntry): void {
    if (map.has(key)) map.delete(key) // refresh recency
    map.set(key, value)
    evictOverBudget(
      map,
      (entry) => entry.bytesRead,
      {
        maxCount: TRACE_FILE_MEMO_CAP,
        maxBytes: TRACE_MEMO_BYTE_BUDGET,
        keepNewest: TRACE_MEMO_KEEP_NEWEST
      },
      (entry) => Date.now() - entry.touchedAt < TRACE_MEMO_MIN_RESIDENCY_MS
    )
  }

  /**
   * Checkpoint refs + compact markers of one session file, routed through
   * the SAME incremental cache as the pager (H6): only the appended bytes
   * are read on growth, never the whole file per size change — a polling
   * checkpoint rail stays O(appended) instead of O(n\u00b2) in I/O.
   */
  private async segmentOfFile(file: string): Promise<{ refs: { index: number; id: string }[]; markers: TraceBoundaryMarker[] }> {
    const blocks = await this.blocksOf(file, 'claude')
    // Keyed on the bytes read as well as the array — see index(): an append
    // extends the cached array in place now, so identity alone would pin the
    // pre-growth refs.
    const bytesRead = this.cache.get(file)?.bytesRead ?? 0
    const memo = this.segmentMemo.get(file)
    if (memo && memo.blocks === blocks && memo.bytesRead === bytesRead) {
      return { refs: memo.refs, markers: memo.markers }
    }
    const refs = blocks.map((b) => ({ index: b.index, id: b.id }))
    const markers = this.cache.get(file)?.compactMarkers ?? []
    TraceReader.cappedSet(this.segmentMemo, file, { blocks, refs, markers, bytesRead })
    return { refs, markers }
  }

  /**
   * Session-file watch spec for SessionTurnSync (harness-integration-contract):
   * the file to poll + the harness's turn parser, or null when this terminal
   * has no file-derived history (unbound, scrape-only harness, plain shell).
   * Fully registry-driven: the harness entry owns both the parser and the
   * (security-validated) file resolution, so a conforming harness needs no
   * edits here. A missing file is fine — the sync polls until it appears.
   */
  watchSpec(terminalId: string): SessionWatchSpec | null {
    const hit = this.store.nodeAcrossWorkspaces(terminalId)
    if (!hit || hit.node.kind !== 'terminal') return null
    const node = hit.node
    const harness = harnessFor(node.command)
    if (!harness?.parseTurns || !harness.watchFile) return null
    const options = this.watchOptionsFor(node)
    const file = harness.watchFile(node, options)
    if (!file) return null
    const parse = harness.parseTurnsFor?.(file, options) ?? harness.parseTurns
    return { file, parse, finality: harness.turnFinality }
  }

  /**
   * The LATEST checkpoint only — perf tier T1 (trace-perf-architecture). A card
   * that is merely VISIBLE needs the last turn, not the whole history and never
   * a PTY. So this reads a bounded TAIL of the session JSONL and returns the
   * last complete turn: prompt, reply, title. O(tail), not O(file); a 100 MB
   * transcript costs the same as a 10 KB one.
   *
   * The tail can start mid-turn, so the parser's FIRST record may be partial —
   * but the LAST record is always complete (the file ends at the newest
   * append), and that is the only one a card shows. The absolute checkpoint
   * COUNT is deliberately not computed here: it needs the whole file, which is
   * the cost this tier exists to avoid. Callers that need a count pay for it on
   * zoom (the full paged parse) or from a persisted counter.
   */
  latestCheckpoint(
    terminalId: string,
    tailBytes = 256 * 1024
  ): Promise<{ prompt: string; reply: string; title?: string } | null> {
    // Concurrent asks for one card (the IPC poll and a phone, two canvases)
    // share one stat/read/parse.
    const pending = this.latestReads.get(terminalId)
    if (pending) return pending
    const read = this.readLatestCheckpoint(terminalId, tailBytes).finally(() => this.latestReads.delete(terminalId))
    this.latestReads.set(terminalId, read)
    return read
  }

  private async readLatestCheckpoint(
    terminalId: string,
    tailBytes: number
  ): Promise<{ prompt: string; reply: string; title?: string } | null> {
    const spec = this.watchSpec(terminalId)
    if (!spec || !existsSync(spec.file)) return null
    let size: number
    let mtimeMs: number
    try {
      const st = await stat(spec.file)
      size = st.size
      mtimeMs = st.mtimeMs
    } catch {
      return null
    }
    // Stat-guard: an unchanged file (same path, size, mtime) returns the cached
    // turn with no open/read/parse. This is the fleet-poll fast path — most
    // agents are idle, so most ticks land here and cost only the stat above.
    const cached = this.latestCache.get(terminalId)
    if (cached && cached.file === spec.file && cached.size === size && cached.mtimeMs === mtimeMs) {
      return cached.value
    }
    const remember = (
      value: { prompt: string; reply: string; title?: string } | null
    ): { prompt: string; reply: string; title?: string } | null => {
      // cappedSet: a turn's prompt+reply can run hundreds of KB, keyed by
      // every terminal ever polled — the OTHER map M8 forgot.
      TraceReader.cappedSet(this.latestCache, terminalId, { file: spec.file, size, mtimeMs, value })
      return value
    }
    // Escalate the window until it holds a COMPLETE turn. A turn only parses
    // when the window contains its opening user line, so a single heavy turn
    // (huge tool output — a session mid-flight can exceed 256 KB in one turn)
    // reads empty from a small tail. Grow 256 KB → 1 MB → 4 MB, and NO further
    // (perf, 2026-12-20): the whole-file step turned one long-running turn in
    // an 85 MB transcript into an 85 MB read + parse on every append. Past the
    // cap the card keeps the last turn it showed for this file (still the
    // newest COMPLETE one — the open turn has not finished), or none.
    const lastKnown = cached && cached.file === spec.file ? cached.value : null
    const cap = Math.max(tailBytes, LATEST_TAIL_CAP_BYTES)
    for (let window = Math.min(tailBytes, cap); ; window = Math.min(window * 4, size, cap)) {
      let records: TurnRecord[]
      try {
        const start = Math.max(0, size - window)
        const len = Math.min(size, window)
        const fh = await open(spec.file, 'r')
        let text: string
        try {
          const buf = Buffer.alloc(len)
          await fh.read(buf, 0, len, start)
          text = buf.toString('utf8')
        } finally {
          await fh.close()
        }
        // Drop the first line only when we read from mid-file — it is almost
        // certainly a partial JSONL record the parser cannot use. A window that
        // reached the start of the file keeps every line.
        const lines = text.split('\n')
        const usable = start > 0 && lines.length > 1 ? lines.slice(1) : lines
        records = spec.parse(usable)
      } catch {
        return null // a transient read error — do NOT cache, retry next tick
      }
      const last = records[records.length - 1]
      if (last) {
        return remember({
          prompt: last.prompt,
          reply: last.reply,
          ...(last.title ? { title: last.title } : {})
        })
      }
      // No complete turn in this window. If we have now read the whole file,
      // there genuinely is none; at the cap, the last one known stands.
      if (size - window <= 0) return remember(null)
      if (window >= cap) return remember(lastKnown)
    }
  }

  /**
   * ONE FILE's parsed document — blocks, the compaction boundaries the file
   * itself declares, and the byte offset both were derived from.
   *
   * Additive seam for stream.ts (one-stream T1): the lineage-wide reader
   * walks a chain through THIS cache instead of standing up a second one.
   * Two caches over the same transcripts would be exactly the duplication
   * that design removes — and these files run to 119 MB, so a second copy is
   * not an abstraction cost, it is the "out of application memory" incident
   * TRACE_MEMO_BYTE_BUDGET already exists to prevent.
   *
   * Never throws: an unreadable file reads as an empty document (blocksOf
   * logs and returns []), and the stream reports it as missing rather than
   * failing a whole chain for one absent predecessor.
   */
  async documentOf(file: string, kind: TraceKind = 'claude'): Promise<TraceDocument> {
    const blocks = await this.blocksOf(file, kind)
    const cached = this.cache.get(file)
    return {
      blocks,
      markers: cached?.compactMarkers ?? [],
      bytesRead: cached?.bytesRead ?? 0,
      ...(cached?.tailBlockBytes !== undefined ? { tailBlockBytes: cached.tailBlockBytes } : {})
    }
  }

  /** Identity-keyed trace window for a terminal (see the contract note). */
  async page(
    terminalId: string,
    request: TracePageRequest = {}
  ): Promise<TracePage & { source: TraceSource }> {
    const hit = this.store.nodeAcrossWorkspaces(terminalId)
    if (!hit || hit.node.kind !== 'terminal') return { blocks: [], total: 0, source: null }
    const node = hit.node
    const transcript = this.transcriptOf(node)
    if (!transcript) return { blocks: [], total: 0, source: null }
    const blocks = await this.blocksOf(transcript.file, transcript.kind)
    return { ...pageTraceBlocks(blocks, request), source: transcript.kind }
  }

  /**
   * The session file this card's trace is read from, and whose parser reads
   * it — straight off the registry (watchFile + traceParser), the same
   * resolver the turn rail polls, so the drawer and the rail can never name
   * different files. Unbound, scrape-only, plain shell, or not on disk: null.
   */
  transcriptOf(node: TerminalNodeData): { file: string; kind: TraceKind } | null {
    const harness = harnessFor(node.command)
    if (!harness?.watchFile || !harness.traceParser) return null
    const file = harness.watchFile(node, this.watchOptionsFor(node))
    return file && existsSync(file) ? { file, kind: harness.id } : null
  }

  private watchOptionsFor(node: TerminalNodeData): HarnessWatchOptions {
    return {
      ...this.options,
      piSessionsRoot: this.options.piSessionsRootFor?.(node) ?? this.options.piSessionsRoot,
      piAgentDir: this.options.piAgentDirFor?.(node) ?? this.options.piAgentDir
    }
  }

  private claudeFile(node: TerminalNodeData): string | null {
    if (!isClaudeCommand(node.command) || !node.claudeSessionId) return null
    const file = locateClaudeSessionFile(node.cwd, node.claudeSessionId, this.options.projectsDir)
    return existsSync(file) ? file : null
  }

  private async blocksOf(
    file: string,
    kind: TraceKind
  ): Promise<TraceBlock[]> {
    const pending = this.blockReads.get(file)
    if (pending) return pending
    const read = this.readBlocksOf(file, kind).finally(() => {
      if (this.blockReads.get(file) === read) this.blockReads.delete(file)
    })
    this.blockReads.set(file, read)
    return read
  }

  private async readBlocksOf(
    file: string,
    kind: TraceKind
  ): Promise<TraceBlock[]> {
    try {
      const info = await stat(file)
      const lineageKey =
        kind === 'codex' && rolloutIdFromRolloutPath(file) !== null
          ? codexBaseChain(file, { sessionsDir: this.options.codexSessionsDir })
              .map((segment) => `${segment.file}:${segment.endByteOffset}`)
              .join('|')
          : ''
      const cached = this.cache.get(file)
      if (cached && info.size === cached.bytesRead && cached.lineageKey === lineageKey) {
        // Unchanged: zero I/O — but still a TOUCH. The old FIFO only
        // refreshed recency on growth, so an idle-but-viewed file aged
        // toward the eviction tail exactly as if nobody was looking at it.
        const touched = { ...cached, touchedAt: Date.now() }
        this.cache.delete(file)
        this.cache.set(file, touched)
        return touched.blocks
      }
      if (cached && info.size > cached.bytesRead && cached.lineageKey === lineageKey) {
        // Append-only growth with the SAME ancestry: read ONLY the new bytes,
        // and PARSE only them — the cached parser resumes where it stopped.
        // When a base appears/disappears, the parser is incompatible with the
        // new lineage and the full-file path below must rebuild it from zero.
        const fresh: string[] = []
        const remainder = await readLines(
          file,
          cached.bytesRead,
          info.size - cached.bytesRead,
          cached.remainder,
          (line) => fresh.push(line)
        )
        return this.ingest(file, kind, fresh, remainder, info.size, cached, lineageKey)
      }
      // First read or a shrink (/rewind truncation): reload — streamed, so a
      // 90MB session file is never four copies of itself in flight.
      const lines: string[] = []
      const remainder = await readLines(file, 0, info.size, Buffer.alloc(0), (line) =>
        lines.push(line)
      )
      return this.ingest(file, kind, lines, remainder, info.size, undefined, lineageKey)
    } catch (error) {
      console.error('Trace read failed:', error)
      return []
    }
  }

  /**
   * Parse what the reader gathered and cache it; the tail waits.
   *
   * With `carry`, this is an APPEND: the cached parser is fed the fresh lines
   * only, and everything it accumulated before stands. Without it — a first
   * read, or a shrink after a /rewind truncation — a new parser is fed every
   * line, which is the whole-file parse the resumable one is defined against.
   * Either way `fresh` is dropped once this returns: the entry keeps counts.
   */
  private ingest(
    file: string,
    kind: TraceKind,
    fresh: string[],
    remainder: Buffer,
    bytesRead: number,
    carry?: Pick<CacheEntry, 'parser' | 'lineCount' | 'tailLineBytes'>,
    lineageKey = ''
  ): TraceBlock[] {
    const parser = carry?.parser ?? this.parserFor(kind, file)
    parser.feed(fresh)
    const blocks = parser.blocks()
    const claude = isClaudeParser(parser) ? parser : null
    const before = carry?.lineCount ?? 0
    const tailLineBytes = claude
      ? tailLineBytesAfter(claude.blockLines(), before, fresh, carry?.tailLineBytes)
      : undefined
    const tailBlockBytes =
      tailLineBytes === undefined ? undefined : tailLineBytes + remainder.length
    TraceReader.cappedSetSized(this.cache, file, {
      file,
      bytesRead,
      touchedAt: Date.now(),
      remainder,
      lineCount: before + fresh.length,
      ...(tailLineBytes !== undefined ? { tailLineBytes } : {}),
      blocks,
      compactMarkers: claude?.markers() ?? [],
      lineageKey,
      parser,
      ...(tailBlockBytes !== undefined ? { tailBlockBytes } : {})
    })
    return blocks
  }

  /**
   * A fresh, resumable parser for one harness's transcript. A Codex
   * continuation rollout starts out holding the base history it carries on
   * from (codex-lineage.ts), so its blocks number on from the conversation
   * rather than from 1 — and keep the identities the base gave them.
   */
  private parserFor(kind: TraceKind, file: string): TraceBlockAccumulator {
    const make = HARNESS_BY_ID[kind].traceParser
    if (!make) throw new Error(`${kind} declares no trace parser`)
    return make(file, this.options)
  }
}

/** Only Claude's parser knows compact boundaries and where each block opened. */
function isClaudeParser(parser: TraceBlockAccumulator): parser is ClaudeTraceAccumulator {
  return typeof (parser as ClaudeTraceAccumulator).blockLines === 'function'
}

/**
 * The finality read's ceiling. Past this the answer is "unknown", which reads
 * as OPEN — the conservative direction stream-finality.ts has always taken.
 *
 * 8 MiB is roughly forty times the largest single exchange measured on the
 * owner's machine and still one bounded read; a turn whose own records run
 * longer than that is a turn nobody can settle cheaply, and freezing a card
 * on a "still working" is far cheaper than a multi-megabyte read per poll.
 */
export const TAIL_BLOCK_SPAN_CAP = 8 * 1024 * 1024

/**
 * The LAST block's own byte span: its opening line, to EOF.
 *
 * SUMMED BACKWARDS, over one exchange's lines only. A forward prefix over the
 * whole file would be exact for every block and costs 1.5 s on a 142 MB
 * transcript (measured 2026-09-07) — a price every ingest would pay for an
 * answer only the tail ever needs. This is O(the tail exchange).
 *
 * The sum is a LOWER-BOUND-SAFE approximation of the span: blank lines are
 * dropped before this parser sees them (readLines pushes only non-empty
 * lines), so a transcript with blank lines inside its last exchange yields a
 * span slightly SHORT of the truth. stream-finality.ts adds its own backoff
 * for that, and a window that opens mid-record simply drops its torn first
 * line the way every window here already does.
 */
/**
 * tailBlockSpan without the lines: the bytes of the complete lines from the
 * last block's opener on, carried across appends as a running sum.
 *
 * `before` lines were fed earlier and `held` is their sum; `fresh` were just
 * fed. Openers only move forward, so the last one is either the opener `held`
 * was summed from (an append inside the open exchange: add the fresh lines)
 * or one inside `fresh` (sum the fresh lines from it). Past
 * TAIL_BLOCK_SPAN_CAP the exact figure stops mattering — the finality read
 * declines anything that large — so the sum stops there, as tailBlockSpan's
 * does.
 */
export function tailLineBytesAfter(
  blockLines: readonly number[],
  before: number,
  fresh: readonly string[],
  held: number | undefined
): number | undefined {
  const opener = blockLines[blockLines.length - 1]
  if (opener === undefined || opener < 0) return undefined
  const start = opener >= before ? opener - before : 0
  let span = opener >= before ? 0 : held
  if (span === undefined || start > fresh.length) return undefined
  for (let at = start; at < fresh.length && span <= TAIL_BLOCK_SPAN_CAP; at += 1) {
    span += Buffer.byteLength(fresh[at]) + 1
  }
  return span
}

export function tailBlockSpan(
  lines: readonly string[],
  blockLines: readonly number[],
  remainderBytes: number
): number | undefined {
  const from = blockLines[blockLines.length - 1]
  if (from === undefined || from < 0 || from >= lines.length) return undefined
  let span = remainderBytes
  for (let at = lines.length - 1; at >= from; at -= 1) {
    span += Buffer.byteLength(lines[at]) + 1
    // BOUNDED: a runaway exchange stops costing arithmetic the moment it is
    // past anything the finality read would agree to open.
    if (span > TAIL_BLOCK_SPAN_CAP) return span
  }
  return span
}
