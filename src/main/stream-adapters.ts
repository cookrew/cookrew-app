// THE FIVE OLD ROUTES, ANSWERED FROM THE ONE READER (one-stream T2).
//
// The design's migration step 2, verbatim: "the old store is kept read-only
// for one release under the same path, and the old routes keep answering from
// it behind a flag, so a regression is a flag flip, not a restore."
//
//   COOKREW_STREAM_ADAPTERS unset/1/on  → /turns /latest /trace /trace/index
//                                         /trace/markers answer from the stream
//   COOKREW_STREAM_ADAPTERS=0/off/false → they answer from the old store,
//                                         through code this module never runs
//
// THE FLAG-OFF PATH IS NOT REIMPLEMENTED HERE. This handler returns false and
// mobile-api.ts's original handlers run, untouched, below it. That is the only
// way "a regression is a flag flip" is true: an adapter that also rewrote the
// fallback would have two ways to be wrong.
//
// BYTE-COMPATIBILITY IS THE GATE, and it is met field by field:
//
//   /turns          index←ordinal, uuid←identity, title/seenAt←marks,
//                   scrollLine←mark.anchor, reply capped at 4000 exactly as
//                   both old parsers cap it, final by the next-user rule with
//                   the settled tail rule at the end. Paged windows go
//                   through pageTurns — the SAME function, so the window
//                   arithmetic cannot drift.
//   /latest         the tail block's prompt/reply, plus a title when a mark
//                   carries one (see the stated difference at the bottom).
//   /trace/index    {index←ordinal, id←identity, title←the 80-cap of the
//                   light index's head — proven identical in stream-turns.ts}
//   /trace          today's TraceBlock exactly, stream extras stripped, the
//                   parser's own `final`/`outcome` passed through untouched,
//                   windowed by pageTraceBlocks — again the SAME function.
//   /trace/markers  ◆ compact with its preTokens/postTokens, ⇥ clear with the
//                   predecessor's session id, ⟲ rewind from the restore stack.
//
// THE ONE COORDINATE CHANGE, stated so nobody discovers it: `index` was the
// block's position in ITS OWN FILE and is now its position in the WHOLE
// chain. For a card that has never compacted the two numbers are identical
// and every response is byte-identical. For a card that HAS compacted they
// differ — and the old number is the one that made 400+ checkpoints
// unaddressable, so this difference is the fix, not a regression.
//
// STATED DIFFERENCE: /latest gains `title`. The old file path could never
// produce one (its parser does not carry titles), so a Sous title was
// invisible there. With marks it is available for the price of a map lookup,
// and the field was already optional in the contract because door cards send
// it. Nothing else changes shape.

import type { HarnessId } from '../shared/harness-catalog'
import type http from 'node:http'
import { respondJson } from './mobile-http'
import {
  bareTurnRecordsOfStream,
  markFieldsOf,
  traceBlockOf,
  traceIndexEntryOfBlock,
  turnRecordsOfStream,
  withTurnMarks,
  type StreamMarkFields
} from '../shared/stream-turns'
import type { TurnRecord } from '../shared/turn'
import { pageTraceBlocks, type TraceBoundaryMarker } from '../shared/trace-blocks'
import type { StreamService } from './stream-service'
import type { StreamBlock } from './stream'

/** The only four words that turn the stream off. Everything else — including
 *  a typo — leaves it ON, because the default is now ON and a mistyped
 *  variable must not silently restore the old store. */
const OFF_WORDS = /^(0|off|false|no)$/i

/**
 * Is the stream answering the old routes? YES, unless told otherwise.
 *
 * ON BY DEFAULT SINCE T4 (2026-09-07). Until T4 this returned false when
 * unset, and the reason was concrete: `/turns` takes titles from the marks
 * ledger, which held nothing, so every title on every rail would have
 * vanished the moment it shipped. scripts/one-stream-migrate-marks.mjs
 * --write carries the old store's titles, seen-ats, anchors, pins and forks
 * across, and with that done the flag flips.
 *
 * THE ROLLBACK PATH, written here because this is where somebody will look
 * for it at 2am:
 *
 *   COOKREW_STREAM_ADAPTERS=0   (or off / false / no)
 *
 * set in the app's environment and restarted. The five old routes then answer
 * from turn-store.ts again, which is still on disk and still read — T4 made it
 * read-only, not absent, exactly so a regression is a flag flip rather than a
 * restore. What a rollback costs is every turn that landed while the flag was
 * on: the old store stopped being written at T4, so its ledgers are frozen at
 * the migration and a rolled-back rail is short by however long the flag was
 * up. Marks written in that window survive and re-appear on the flip forward.
 *
 * The four off-words are matched after a trim and case-insensitively; a typo
 * ('offf', 'flase') leaves the stream ON. That asymmetry is deliberate: an
 * unreadable value should fail towards the state this release intends, not
 * towards the one it is retiring.
 */
export function streamAdaptersEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = env.COOKREW_STREAM_ADAPTERS
  if (raw === undefined) return true
  return !OFF_WORDS.test(raw.trim())
}

export interface StreamAdapterDeps {
  stream?: StreamService
  /** Read once per process in production; injected in tests. */
  env?: NodeJS.ProcessEnv
}

/** Everything the five answers are derived from, read ONCE per request. */
interface StreamView {
  blocks: StreamBlock[]
  marks: (identity: string) => StreamMarkFields | undefined
  total: number
  tailFinal: boolean
}

/**
 * The whole stream's blocks for this card, plus the settled tail finality.
 *
 * Yes, this materialises the window the old routes materialised — they each
 * held the whole current file's blocks too. What it never does is hold the
 * whole CHAIN's bytes: blocks come from trace.ts's per-file cache (appended
 * bytes only after the first read) and the light index is what spans the
 * chain. The adapters are a one-release compatibility layer over a paging
 * API; the paging API is what T3's renderer moves to.
 */
async function viewOf(service: StreamService, terminalId: string): Promise<StreamView> {
  const tail = await service.tailState(terminalId)
  const page = await service.blocks(terminalId, { limit: Math.max(1, tail.total) })
  const marks = service.marks(terminalId)
  return {
    blocks: page.blocks,
    marks: (identity) => markFieldsOf(marks.get(identity)),
    total: page.total,
    tailFinal: tail.final
  }
}

/** Number off the query string, or nothing — never a NaN a pager would act on. */
function num(url: URL, key: string): number | undefined {
  const raw = url.searchParams.get(key)
  const parsed = raw === null ? NaN : Number(raw)
  return Number.isFinite(parsed) ? parsed : undefined
}

/** Only a local transcript with a walkable chain supersedes the old store.
 * A door, a scrape card, or a session file that has not appeared yet doesn't. */
async function fileSource(deps: StreamAdapterDeps, terminalId: string) {
  const service = deps.stream
  if (!service || !streamAdaptersEnabled(deps.env) || service.sourceOf(terminalId) !== 'file') return null
  const chain = await service.chain(terminalId)
  const file = chain.files.at(-1)
  if (!file) return null
  return { service, kind: file.kind }
}

/** Both Chat and its exact-read acknowledgement use this projection. Null
 * means use the legacy reader; an empty result means no matching checkpoint. */
export async function streamTurnHistory(
  deps: StreamAdapterDeps,
  terminalId: string,
  named?: (record: TurnRecord) => boolean
): Promise<TurnRecord[] | null> {
  try {
    const source = await fileSource(deps, terminalId)
    if (!source) return null
    const { service } = source
    /** Bare records with the marks of this moment: a title and a read change without a transcript. */
    const answer = (bare: readonly TurnRecord[]): TurnRecord[] => {
      const marks = service.marks(terminalId)
      const records = bare.map((record) =>
        withTurnMarks(record, record.uuid === undefined ? undefined : markFieldsOf(marks.get(record.uuid)))
      )
      return named ? records.filter(named) : records
    }
    // The turns as they were kept, while every transcript they were read from
    // stands as it was (kept-turns.ts): an agent at rest costs no read at all.
    const keeper = service.keptTurns
    const chain = keeper ? await service.chain(terminalId) : null
    const kept = keeper && chain ? await keeper.standing(terminalId, chain) : null
    if (kept !== null) return answer(kept)
    const sight = keeper && chain ? await keeper.sight(terminalId, chain) : null
    const tail = await service.tailState(terminalId)
    // Most taps acknowledge the tail: don't read older files in that case.
    // Only use the tail when it has the index's ordinal, as GET /turns does.
    if (named && tail.block && tail.block.ordinal === tail.total) {
      const marks = service.marks(terminalId)
      const [record] = turnRecordsOfStream([tail.block], (id) => markFieldsOf(marks.get(id)), {
        total: tail.total,
        tailFinal: tail.final
      })
      if (named(record)) return [record]
    }
    // The whole stream's blocks, as viewOf reads them; the marks are attached
    // by `answer`, once.
    const page = await service.blocks(terminalId, { limit: Math.max(1, tail.total) })
    const bare = bareTurnRecordsOfStream(page.blocks, { total: page.total, tailFinal: tail.final })
    if (keeper && sight) {
      // Not waited for: the answer goes out, and is kept if no transcript
      // moved while it was read.
      void keeper.keep(terminalId, sight, () => service.chain(terminalId), {
        total: page.total,
        tail:
          tail.block === null || tail.kind === null
            ? null
            : {
                id: tail.block.id,
                file: tail.block.file,
                kind: tail.kind,
                final: tail.block.final === true,
                span: tail.tailBytes ?? null
              },
        tailFinal: tail.final,
        records: bare
      })
    }
    return answer(bare)
  } catch (error) {
    console.error('stream turn history failed, falling back to the old store:', error)
    return null
  }
}

/** The old store's answer for a card the stream does not read. */
export interface LegacyTurnDeps {
  turnHistory?: (terminalId: string) => Promise<TurnRecord[]>
  turns: { history: (terminalId: string) => TurnRecord[] }
}

/**
 * A card's turns as GET /turns answers them: the stream's, else the old store's. The route, the exact read and the
 * fleet's word of an agent's newest reply (fleet/rest-reply.ts) all ask this, so the three cannot say different things.
 */
export async function turnHistoryOf(
  deps: StreamAdapterDeps & LegacyTurnDeps,
  terminalId: string,
  named?: (record: TurnRecord) => boolean
): Promise<TurnRecord[]> {
  const streamed = await streamTurnHistory(deps, terminalId, named)
  if (streamed !== null) return streamed
  const legacy = deps.turnHistory ? await deps.turnHistory(terminalId) : deps.turns.history(terminalId)
  return named ? legacy.filter(named) : legacy
}

/** GET /latest — the last exchange only. Null for a card with no history,
 *  exactly as the tail-read path answers an empty file. */
function serveLatest(response: http.ServerResponse, view: StreamView): void {
  const block = view.blocks[view.blocks.length - 1]
  if (block === undefined) {
    respondJson(response, 200, null)
    return
  }
  const title = view.marks(block.id)?.title
  respondJson(response, 200, {
    prompt: block.prompt,
    reply: block.reply,
    ...(title !== undefined ? { title } : {})
  })
}

/** GET /trace/index — identity + title, whole range, `afterIndex` cursor. */
function serveTraceIndex(response: http.ServerResponse, url: URL, view: StreamView): void {
  const afterIndex = num(url, 'afterIndex')
  const entries = view.blocks.map(traceIndexEntryOfBlock)
  respondJson(
    response,
    200,
    afterIndex === undefined ? entries : entries.filter((entry) => entry.index > afterIndex)
  )
}

/** GET /trace — an identity-keyed window of blocks. */
function serveTracePage(
  response: http.ServerResponse,
  url: URL,
  view: StreamView,
  source: HarnessId | null
): void {
  const page = pageTraceBlocks(view.blocks.map(traceBlockOf), {
    beforeIndex: num(url, 'beforeIndex'),
    afterIndex: num(url, 'afterIndex'),
    aroundIndex: num(url, 'aroundIndex'),
    limit: num(url, 'limit')
  })
  respondJson(response, 200, { ...page, source })
}

/**
 * GET /trace/markers — ◆ compact, ⇥ clear, ⟲ rewind.
 *
 * Every one of them is now DERIVED, in one coordinate space. The old handler
 * had to reconstruct the segment boundary by re-reading the current file,
 * checking whether its first checkpoint was T1, and deciding whether to
 * attach the predecessor to an existing ◆ or stand a ⇥ beside it. The stream
 * already knows: a block is `compacted` because its own file declared a
 * boundary in front of it, or because it opens a file the chain rotated INTO
 * — and only the second kind carries a predecessor.
 */
export function markersOf(view: StreamView, rewinds: readonly number[]): TraceBoundaryMarker[] {
  const markers: TraceBoundaryMarker[] = []
  for (const block of view.blocks) {
    if (!block.compacted) continue
    const facts = block.compaction
    const previous = block.previousSessionId
    markers.push({
      // A declared in-file boundary is a ◆; a bare rotation with nothing in
      // the file is the ⇥ a /clear leaves behind.
      kind: facts !== undefined ? 'compact' : previous !== undefined ? 'clear' : 'compact',
      afterIndex: block.ordinal - 1,
      ...(facts?.preTokens !== undefined ? { preTokens: facts.preTokens } : {}),
      ...(facts?.postTokens !== undefined ? { postTokens: facts.postTokens } : {}),
      ...(previous !== undefined ? { previousSessionId: previous } : {})
    })
  }
  for (const toIndex of rewinds) {
    // A rewind that targeted the live checkpoint of its file is a no-op and
    // has never been drawn; the same guard, in the stream's ordinals.
    if (toIndex > 0 && toIndex < view.total) markers.push({ kind: 'rewind', afterIndex: toIndex, toIndex })
  }
  return markers.sort((a, b) => a.afterIndex - b.afterIndex)
}

/**
 * The four other adapters; /turns uses streamTurnHistory with the read mark.
 * False hands the request back to mobile-api.ts's original handlers.
 */
export async function handleStreamAdapters(
  request: http.IncomingMessage,
  response: http.ServerResponse,
  url: URL,
  deps: StreamAdapterDeps
): Promise<boolean> {
  if ((request.method ?? 'GET') !== 'GET') return false
  const match = url.pathname.match(/^\/api\/terminal\/([^/]+)\/(latest|trace|trace\/index|trace\/markers)$/)
  if (match === null) return false
  let terminalId: string
  try {
    terminalId = decodeURIComponent(match[1])
  } catch {
    respondJson(response, 400, { error: 'bad terminal' })
    return true
  }
  try {
    const source = await fileSource(deps, terminalId)
    if (!source) return false
    const { service, kind } = source
    const view = await viewOf(service, terminalId)
    if (match[2] === 'latest') serveLatest(response, view)
    else if (match[2] === 'trace/index') serveTraceIndex(response, url, view)
    else if (match[2] === 'trace/markers') {
      respondJson(response, 200, markersOf(view, service.rewindPoints(terminalId)))
    } else {
      serveTracePage(response, url, view, kind)
    }
    return true
  } catch (error) {
    // An adapter that throws must not become a 500 where the old route
    // answered: hand the request back and let the original handler serve it.
    // The flag exists for a systematic regression; this is the per-request
    // one, and it degrades to exactly today's behaviour.
    console.error('stream adapter failed, falling back to the old store:', error)
    return false
  }
}
