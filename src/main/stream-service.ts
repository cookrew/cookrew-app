// THE ONE READER, AS THE ROUTES SEE IT (one-stream T2).
//
// T1 built the pieces: stream-chain.ts decides WHICH files are the stream,
// stream.ts reads them as one, marks.ts stores the only thing that is not in
// them, stream-marks.ts performs the single join. This module composes those
// four into the one object the HTTP layer depends on, so that:
//
//   · mobile-api.ts gains ONE dep, not five, and the routes stay testable
//     against a hand-built service with no disk under it;
//   · the composition — which chain a non-Claude harness has, where the marks
//     ledger lives, how a tail's finality is settled — is decided once, here,
//     instead of once per route.
//
// WHAT IS NOT HERE. 'door' and 'scrape' cards. They have no transcript this
// process can read (a door's record lives at someone else's app; a scrape
// card's record is the PTY and nothing else), so `sourceOf` reports them and
// the routes answer them from the SAME providers the old routes use. That is
// the design's own line: "for a harness with no file ('scrape' in
// transcript-source.ts) the PTY tracker still provides it — that is the one
// place scraping remains."

import { existsSync, statSync } from 'node:fs'
import path from 'node:path'
import { harnessFor } from './harness'
import { harnessHas } from './harness-features'
import { restorePointIndex } from '../shared/model'
import type { TerminalNodeData } from '../shared/model'
import { claudeStreamChain, type ChainOptions, type StreamChain } from './stream-chain'
import {
  createStreamReader,
  STREAM_PAGE_DEFAULT_LIMIT,
  type StreamBlocksRequest,
  type StreamBlocksResult,
  type StreamReaderDeps,
  type StreamTailResult
} from './stream'
import { createCheckpointReader, type CheckpointsResult } from './stream-marks'
import {
  markFileFor,
  readMarks,
  writeMark,
  type Mark,
  type MarkOptions,
  type MarkPatch,
  type MarkResult
} from './marks'
import { createStreamIndexStore, type MaterialisedIndex } from './stream-materialise'
import type { ProjectedCheckpoint } from '../shared/stream-projection'
import {
  defaultStreamStateDir,
  readStreamState,
  streamStateFileFor,
  writeStreamState,
  type RollbackMark,
  type StreamStateOptions
} from './stream-state'
import { createKeptTurns, keptTurnsEnabled, type KeptTurnsStore } from './kept-turns'
import { tailIsFinal, type FinalityDeps } from './stream-finality'
import { transcriptSourceFor, type TranscriptSource } from './transcript-source'
import { parseSubagentStreamId } from '../shared/subagents'
import type { PackedRollouts } from './codex-packed'
import { blocksOfRows, filesOfRows, windowRows } from './stream-window'
import type { TraceDocument, TraceKind } from './trace'

/** The tail, with the finality question answered. */
export interface StreamTailState extends StreamTailResult {
  /**
   * The settled rule (stream-finality.ts). Note it is NOT simply `!open`:
   * `open` is the raw block evidence T1 could see, `final` is that plus
   * Claude's end-of-turn marker read from the tail. A tail with neither is
   * open-and-not-final; there is no third state.
   */
  final: boolean
  /** Which parser the tail file is read with; null for an empty stream. */
  kind: TraceKind | null
  /** Length of the whole stream, so a live subscriber can size the rail. */
  total: number
}

/** The HTTP layer's whole view of the stream. */
export interface StreamService {
  /** Where this card's record comes from, or null when no such terminal is
   *  known — the 404 the new routes answer with. */
  sourceOf(terminalId: string): TranscriptSource | null
  /** Which transcripts ARE this card's stream (the live route stats the tail
   *  of this; the /trace adapter reads its kind off it). */
  chain(terminalId: string): Promise<StreamChain>
  /** The one join: positions + what is attached to them. */
  checkpoints(terminalId: string): Promise<CheckpointsResult>
  /**
   * Makes a transcript its harness has packed readable (codex-packed.ts), before a person's opening reads it.
   * Asked by /stream/open and /stream/blocks alone: a poll never unpacks. Throws words for the person when it
   * cannot be. OPTIONAL like `materialised`.
   */
  unpacked?(terminalId: string): Promise<void>
  /** A window of blocks, by identity, never the whole chain. */
  blocks(terminalId: string, request?: StreamBlocksRequest): Promise<StreamBlocksResult>
  /** The stream's last block with the settled finality rule applied. */
  tailState(terminalId: string): Promise<StreamTailState>
  marks(terminalId: string): Map<string, Mark>
  writeMark(terminalId: string, patch: MarkPatch): MarkResult
  /**
   * Told the card each time a mark of it was written through this service (a read, a title, a pin); returns the
   * unlisten. OPTIONAL like `materialised`: a test double without it is still a StreamService.
   */
  onMarkWrite?(listener: (terminalId: string) => void): () => void
  /** The ledger's path, so the live route can watch it. Null for an id that
   *  cannot safely name a file. */
  marksFile(terminalId: string): string | null
  /** Checkpoint ordinals this card was rewound TO (node.restoreStack) — the
   *  ⟲ markers /trace/markers has always carried. */
  rewindPoints(terminalId: string): number[]
  /**
   * The materialised index behind `checkpoints` (T2.5). OPTIONAL so a test
   * double — or a service composed without a state directory — is still a
   * StreamService; every caller must be able to answer without it.
   */
  materialised?(terminalId: string): Promise<MaterialisedIndex>
  /** Every /rewind this card has taken, appended, oldest first. The live
   *  route diffs this to emit its `rollback` event. */
  rollbacks?(terminalId: string): Promise<RollbackMark[]>
  /**
   * A card's turn records, kept while its transcripts stand as they were
   * (kept-turns.ts). OPTIONAL like `materialised`: without it every ask of
   * /turns reads the transcripts, which is the same answer.
   */
  keptTurns?: KeptTurnsStore
}

export interface StreamServiceDeps {
  /** The node behind a terminal id, across workspaces. Null = unknown card. */
  nodeOf: (terminalId: string) => TerminalNodeData | null
  /** One file's parsed document, through trace.ts's windowed cache. */
  documentOf: (file: string, kind: TraceKind) => Promise<TraceDocument>
  /** The harness's own session file for a non-Claude card (TraceReader
   *  .watchSpec). Injected because the registry owns that resolution. */
  fileOf?: (node: TerminalNodeData) => string | null
  /**
   * A subagent's own transcript for its stream id (shared/subagents.ts ·
   * subagentStreamId): <session>/subagents/agent-<id>.jsonl under the parent
   * card's session, or null when the parent or its session is unknown. A
   * subagent's stream is one file, read with Claude's parser; it has no
   * marks and no rewinds (both refuse an id with a slash), so it is read-only.
   */
  subagentFile?: (streamId: string) => string | { file: string; kind: TraceKind; synthetic?: boolean } | null
  chainOptions?: ChainOptions
  markOptions?: MarkOptions
  /** Where ~/.cookrew/stream/<id>.json lives, and the clock a rollback mark
   *  is stamped with. */
  stateOptions?: StreamStateOptions
  finality?: FinalityDeps
  exists?: (file: string) => boolean
  /** The packed transcripts of a harness that packs them, and the copies read in their place. */
  packed?: PackedRollouts
  /** False answers every /turns from the transcripts. Default: COOKREW_KEPT_TURNS (kept-turns.ts). */
  keepTurns?: boolean
  /** Test seams. */
  now?: () => number
  chainCoalesceMs?: number
}

/**
 * Which files are a card's stream, for every harness.
 *
 * Claude walks a lineage (stream-chain.ts). Every other harness with a
 * trace parser rotates nothing — one session file is one stream — so its
 * chain is the single file the registry resolves, present or honestly
 * missing. A harness without one has no file-derived stream at all, which
 * `sourceOf` has already reported as 'scrape'. Registry-driven: a new
 * harness's CHAT/LOG needs no edit here (contract rule 4).
 */
export async function streamChainOf(
  node: TerminalNodeData,
  deps: StreamServiceDeps
): Promise<StreamChain> {
  const harness = harnessFor(node.command)
  if (!harness?.traceParser) return { files: [], missing: [] }
  if (harnessHas('sessionLineage', node.command)) return claudeStreamChain(node, deps.chainOptions ?? {})
  const kind: TraceKind = harness.id
  const file = deps.fileOf?.(node) ?? null
  if (file === null) return { files: [], missing: [] }
  const exists = deps.exists ?? existsSync
  return exists(file)
    ? { files: [{ sessionId: node.id, file, kind }], missing: [] }
    : { files: [], missing: [{ sessionId: node.id, file, reason: 'no-transcript' }] }
}

/**
 * How long one resolved chain is reused.
 *
 * NOT a cache — a COALESCER. One request touches the chain several times (the
 * reader resolves it, the adapter reads the tail file's kind off it, the live
 * pass stats its tail), and for Claude each resolution is a rotation walk that
 * reads the head of every file in the lineage. A quarter second folds those
 * into one walk while staying far below the rail's own tick, so a rebind is
 * visible on the very next refresh rather than being pinned by a memo.
 */
export const CHAIN_COALESCE_MS = 250

/**
 * How many terminals a coalescer remembers.
 *
 * It holds a RESOLVED answer per id, and `materialiseOf`'s answer is a whole
 * materialised index — 1,048 rows on the owner's busiest card. In a main
 * process that runs for days, an unbounded map keyed by every card ever looked
 * at is monotonic growth (review, T5 QA 2026-09-07). Oldest-first eviction;
 * insertion order is recency because a re-run deletes and re-sets.
 */
const COALESCE_CAP = 32

/**
 * A per-terminal answer, reused for `ttl` — a COALESCER, not a cache.
 *
 * A failure is never remembered: the next call re-runs rather than serving a
 * quarter second of a wrong answer.
 *
 * AN IN-FLIGHT ANSWER IS SHARED WHATEVER THE CLOCK SAYS. The window is keyed
 * on when a pass STARTED, and a cold materialisation of a real chain runs
 * longer than the window; two passes would then read the state file, both
 * write it, and the second would have built its resume request from the
 * snapshot the first was replacing. So an entry that has not settled is
 * single-flight, and only a settled one expires.
 */
function coalesce<T>(
  run: (terminalId: string) => Promise<T>,
  clock: () => number,
  ttl: number
): Coalesced<T> {
  interface Entry {
    at: number
    settled: boolean
    value: Promise<T>
  }
  const cache = new Map<string, Entry>()
  const ask = async (terminalId: string): Promise<T> => {
    const cached = cache.get(terminalId)
    const at = clock()
    if (cached !== undefined && (!cached.settled || at - cached.at < ttl)) return cached.value
    const entry: Entry = {
      at,
      settled: false,
      value: run(terminalId).catch((error: unknown) => {
        cache.delete(terminalId)
        throw error
      })
    }
    void entry.value.then(
      () => {
        entry.settled = true
      },
      () => {
        entry.settled = true
      }
    )
    cache.delete(terminalId)
    cache.set(terminalId, entry)
    while (cache.size > COALESCE_CAP) {
      const oldest = cache.keys().next()
      if (oldest.done === true) break
      cache.delete(oldest.value)
    }
    return entry.value
  }
  const forget = async (terminalId: string): Promise<void> => {
    const held = cache.get(terminalId)
    await held?.value.catch(() => undefined) // two passes at once would both write the state
    if (cache.get(terminalId) === held) cache.delete(terminalId)
  }
  return Object.assign(ask, { forget })
}

type Coalesced<T> = ((terminalId: string) => Promise<T>) & {
  /** The next ask reads again, whatever the clock says. */
  forget(terminalId: string): Promise<void>
}

/** How far into each transcript the materialised index reaches — the byte
 *  coverage a resume request is judged on (D6, and the review that made it
 *  bytes rather than acquaintance). Mirrors stream-materialise's resumeOf. */
function bytesCovered(entries: readonly ProjectedCheckpoint[]): Map<string, number> {
  const covered = new Map<string, number>()
  for (const row of entries) {
    for (const one of row.occurrences) {
      const bytes = one.byteOffset ?? 0
      const held = covered.get(one.file)
      if (held === undefined || bytes > held) covered.set(one.file, bytes)
    }
  }
  return covered
}

/** A subagent's stream: its one transcript, present or honestly missing. */
/**
 * A subagent's stream: its one transcript, present or honestly missing. A
 * Claude subagent's by default; another harness names its parser, and a
 * built transcript (an Alma task, an OpenCode child) has no file to find.
 */
function subagentChain(agentId: string, entry: string | { file: string; kind: TraceKind; synthetic?: boolean } | null, exists: (file: string) => boolean): StreamChain {
  if (entry === null) return { files: [], missing: [] }
  const { file, kind, synthetic } = typeof entry === 'string' ? { file: entry, kind: 'claude' as TraceKind, synthetic: false } : entry
  return synthetic || exists(file)
    ? { files: [{ sessionId: agentId, file, kind }], missing: [] }
    : { files: [], missing: [{ sessionId: agentId, file, reason: 'no-transcript' }] }
}

/** The coalescing chain resolver — see CHAIN_COALESCE_MS. */
function chainResolver(deps: StreamServiceDeps): Coalesced<StreamChain> {
  const resolve = coalesce(
    async (terminalId: string): Promise<StreamChain> => {
      const sub = parseSubagentStreamId(terminalId)
      if (sub !== null) return subagentChain(sub.agentId, deps.subagentFile?.(terminalId) ?? null, deps.exists ?? existsSync)
      const node = deps.nodeOf(terminalId)
      if (node === null) return { files: [], missing: [] }
      return streamChainOf(node, deps)
    },
    deps.now ?? Date.now,
    deps.chainCoalesceMs ?? CHAIN_COALESCE_MS
  )
  return resolve
}

/**
 * The same reads, a packed transcript's from the copy that stands for it. The stream goes on calling the file
 * by its own name, in its rows and its state: only where its bytes are read changes, and the plain file wins
 * the moment it is back.
 */
function readingPacked(deps: StreamServiceDeps): StreamServiceDeps & Pick<StreamReaderDeps, 'sizeOf'> {
  const { packed } = deps
  if (packed === undefined) return deps
  const plain = deps.exists ?? existsSync
  const placeOf = (file: string): string => (plain(file) ? file : (packed.standIn(file) ?? file))
  return {
    ...deps,
    exists: (file) => plain(file) || packed.standIn(file) !== null,
    documentOf: (file, kind) => deps.documentOf(placeOf(file), kind),
    sizeOf: (file) => {
      try {
        return statSync(placeOf(file)).size
      } catch {
        return null
      }
    }
  }
}

export function createStreamService(given: StreamServiceDeps): StreamService {
  const deps = readingPacked(given)
  const chainOf = chainResolver(deps)
  const markListeners = new Set<(terminalId: string) => void>()

  const readerDeps: StreamReaderDeps = {
    chainOf,
    documentOf: deps.documentOf,
    ...(deps.exists ? { exists: deps.exists } : {}),
    ...(deps.sizeOf ? { sizeOf: deps.sizeOf } : {})
  }
  const reader = createStreamReader(readerDeps)
  // THE RAIL READS THE MATERIALISED INDEX, not the raw walk. The two agree on
  // every card that has never been rewound; where they differ, only this one
  // can say that a /rewind took checkpoints beyond the file and that the
  // blocks after it continue the count rather than reusing it (T2.5).
  const stateOptions = deps.stateOptions ?? {}
  const indexStore = createStreamIndexStore({
    lines: (terminalId, resume) => reader.lines(terminalId, resume),
    readState: (terminalId) => readStreamState(terminalId, stateOptions),
    // A subagent's stream keeps no state file: it is one small transcript,
    // replayed whole on each read, and its id is not a file name.
    writeState: (terminalId, state) =>
      parseSubagentStreamId(terminalId) !== null ? { ok: true } : writeStreamState(terminalId, state, stateOptions),
    ...(deps.now ? { now: deps.now } : {})
  })
  // ONE MATERIALISATION PER REQUEST. /stream/open asks for the rail AND the
  // tail, and each used to drive its own pass — two walks, two state writes
  // and two projections of the same 1,048 rows for one round trip (D6, T5 QA
  // 2026-09-07). The same coalescing window the chain resolver uses, for the
  // same reason: a rebind is visible on the very next refresh rather than
  // being pinned by a memo.
  const materialiseOf = coalesce(
    (terminalId: string) => indexStore.materialise(terminalId),
    deps.now ?? Date.now,
    deps.chainCoalesceMs ?? CHAIN_COALESCE_MS
  )
  const checkpointReader = createCheckpointReader({
    index: materialiseOf,
    marksOf: (terminalId) => readMarks(terminalId, deps.markOptions ?? {}),
    ...(deps.markOptions ? { markOptions: deps.markOptions } : {})
  })
  // Beside the state directory, so a service given a directory of its own
  // keeps its answers there too: ~/.cookrew/stream-turns for the real one.
  const keptTurns = (deps.keepTurns ?? keptTurnsEnabled())
    ? createKeptTurns({
        dir: `${stateOptions.dir ?? defaultStreamStateDir()}-turns`,
        stateFileOf: (terminalId) => streamStateFileFor(terminalId, stateOptions),
        indexOf: async (terminalId) => {
          const index = await materialiseOf(terminalId)
          return { files: filesOfRows(index.entries), cursor: index.cursor, total: index.entries.length }
        },
        // tailState's own question below, for a block and a span that were kept.
        finalOf: (tail, span) =>
          tailIsFinal({ id: tail.id, ...(tail.final ? { final: true } : {}) }, tail.file, tail.kind, deps.finality ?? {}, span),
        ...(deps.now ? { now: deps.now } : {})
      })
    : null

  return {
    sourceOf(terminalId) {
      // A subagent's transcript is a file Claude writes, like its parent's.
      if (parseSubagentStreamId(terminalId) !== null) return deps.subagentFile?.(terminalId) ? 'file' : null
      const node = deps.nodeOf(terminalId)
      return node === null ? null : transcriptSourceFor(node)
    },
    chain: chainOf,
    async unpacked(terminalId) {
      const { packed } = deps
      if (packed === undefined) return
      const { files, missing } = await chainOf(terminalId)
      for (const { file } of [...files, ...missing]) await packed.unpack(file)
      if (missing.some(({ file }) => packed.standIn(file) !== null)) {
        // The chain said it was missing, and the index was drawn without it.
        await chainOf.forget(terminalId)
        await materialiseOf.forget(terminalId)
      }
    },
    checkpoints: (terminalId) => checkpointReader.checkpoints(terminalId),
    materialised: materialiseOf,
    ...(keptTurns ? { keptTurns } : {}),
    async rollbacks(terminalId) {
      return (await materialiseOf(terminalId)).rolledBack
    },
    async blocks(terminalId, request = {}) {
      // THE INDEX ANSWERS THE WINDOW — which rows, which numbers, and WHICH
      // FILES (stream-window.ts, 2026-10-04). This used to be
      // Promise.all([materialiseOf, reader.blocks]) with the walk renumbered
      // from the index afterwards, and reader.blocks() walked the WHOLE chain
      // for every page: 220 MB of transcripts parsed to serve twenty blocks on
      // the owner's busiest card, 30.5 s for the first window after a restart.
      // The index already names the file each row is read from, so only the
      // files a window actually spans are read now, through the same cache.
      const [index, chain] = await Promise.all([materialiseOf(terminalId), chainOf(terminalId)])
      // An index with nothing in it has nothing to address a window by — a
      // card that has never materialised, or one whose state was unreadable.
      // The walk's own answer stands, exactly as it did before.
      if (index.entries.length === 0) return reader.blocks(terminalId, request)
      const members = new Map(chain.files.map((entry) => [entry.file, entry]))
      // ROWS WITHOUT BYTES ARE NOT A PAGE'S WORTH OF ANYTHING. A transcript the
      // chain reports missing, or one the lineage no longer lists AND that is
      // not on disk either — on the owner's busiest card 693 of 1,136 rows
      // live in two such files. The walk never saw them, so neither does the
      // window; one stat per distinct file outside the chain is the price.
      const exists = deps.exists ?? existsSync
      const gone = new Set(index.missing.map((member) => member.file))
      for (const file of filesOfRows(index.entries)) {
        if (!members.has(file) && !exists(file)) gone.add(file)
      }
      const { rows, ...unknown } = windowRows(index.entries, request, STREAM_PAGE_DEFAULT_LIMIT, gone)
      // A file the chain no longer lists is still an address: it rotated out
      // of the lineage, not off the disk. It is read with the chain's own
      // parser — a Claude lineage member, or the rollout a Codex card left
      // when a backtrack moved it to a continuation (codex-lineage.ts).
      const chainKind = chain.files[chain.files.length - 1]?.kind ?? 'claude'
      const kindOf = (file: string): TraceKind => members.get(file)?.kind ?? chainKind
      const sessionIdOf = (file: string): string =>
        members.get(file)?.sessionId ?? path.basename(file, path.extname(file))
      const documents = new Map(
        await Promise.all(
          filesOfRows(rows).map(
            async (file) => [file, await deps.documentOf(file, kindOf(file))] as const
          )
        )
      )
      return {
        blocks: blocksOfRows(rows, documents, sessionIdOf),
        total: index.entries.length,
        missing: index.missing,
        ...unknown
      }
    },
    async tailState(terminalId) {
      // THE MATERIALISED INDEX ANSWERS THE NUMBERS (D6). `total` used to come
      // from a second whole-chain walk asked for one block, and the tail's
      // ordinal from a third; both are facts the index already holds, and
      // taking them from it lets the tail be resolved out of ONE transcript.
      const chaining = chainOf(terminalId)
      const index = await materialiseOf(terminalId)
      const total = index.entries.length
      const ordinals = new Map(index.entries.map((row) => [row.identity, row.ordinal]))
      const covered = bytesCovered(index.entries)
      const [chain, tail] = await Promise.all([
        chaining,
        reader.tail(terminalId, {
          ...(index.cursor.file.length > 0 && index.entries.length > 0
            ? {
                resume: {
                  cursorFile: index.cursor.file,
                  coveredBytes: (file) => covered.get(file)
                }
              }
            : {}),
          ordinalOf: (identity) => ordinals.get(identity)
        })
      ])
      const block = tail.block
      if (block === null) {
        return { ...tail, final: false, kind: null, total }
      }
      const kind = chain.files.find((entry) => entry.file === block.file)?.kind ?? 'claude'
      // The block's OWN span, when the reader could vouch for it (D4, T5 QA
      // 2026-09-07): the finality read opens at this exchange's first record
      // rather than at a fixed 256 KB from EOF, which is what made a
      // tool-heavy Claude turn read as open forever.
      const final = await tailIsFinal(block, block.file, kind, deps.finality ?? {}, tail.tailBytes)
      // `open` follows the SETTLED rule, not just the block's own evidence:
      // a Claude turn that wrote its end_turn is over, and reporting it as
      // still live is what would keep a card spinning after the agent stopped.
      return { ...tail, open: !final, final, kind, total }
    },
    marks: (terminalId) => readMarks(terminalId, deps.markOptions ?? {}),
    writeMark: (terminalId, patch) => {
      const result = writeMark(terminalId, patch, deps.markOptions ?? {})
      if (result.ok) {
        for (const listener of markListeners) {
          try {
            listener(terminalId)
          } catch (error) {
            // A mark is written; a listener's failure is not the write's.
            console.error('A mark listener failed:', error)
          }
        }
      }
      return result
    },
    onMarkWrite: (listener) => {
      markListeners.add(listener)
      return () => void markListeners.delete(listener)
    },
    marksFile: (terminalId) => markFileFor(terminalId, deps.markOptions ?? {}),
    rewindPoints(terminalId) {
      const node = deps.nodeOf(terminalId)
      return (node?.restoreStack ?? [])
        .map((point) => restorePointIndex(point))
        .filter((index) => index > 0)
    }
  }
}
