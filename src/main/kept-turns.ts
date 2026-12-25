// A CARD'S TURNS, KEPT WHILE ITS TRANSCRIPTS STAND AS THEY WERE.
//
// WHAT WAS MEASURED (2026-12-25, the owner's Mac, 170 agents, 159 of them
// offline). A phone or a console draws a line for every agent, and to know
// whether an agent's last reply was read it asks GET /turns for each of them.
// Each answer is made from the card's newest transcript, read and parsed
// whole. In the first five and a half minutes after a restart that was 181
// transcripts, 3.2 GB, a busiest ten seconds at 98% of the thread and stalls of
// up to 0.9 s, to say of 159 agents what was said of them the day before.
//
// AND AFTER (the same day, the same Mac's transcripts, a daemon just started):
// one round of asks about 279 agents at rest, 2.4 GB and 4,859 turns, took
// 14.0 s and 12.0 s of the thread from the transcripts, the slowest answer
// 669 ms. From what was kept: 0.12 to 0.17 s, the slowest 4 to 7 ms, no
// transcript read, and every one of the 279 answers the same bytes.
//
// WHAT IS KEPT. The turn records of a card as its transcripts alone give them
// (shared/stream-turns.ts · bareTurnRecordsOfStream), with a note of
// everything they were read from: every transcript of the chain and how long
// it was, the transcripts the index still names beyond the chain, and the
// index's own file. A later ask is answered from the kept records when all of
// that stands as it was, and from the transcripts when anything does not.
//
// "AS IT WAS" IS NOT "THE SAME SIZE". Claude Code writes to a session long
// after its last message (the stop hooks' summary, the turn's duration, the
// cost, the mode): 358 of 360 transcripts at rest end on such records. So a
// Claude transcript that only GREW is read from where it was kept to its end,
// and stands when every line written since leaves the turn records alone
// (shared/trace-blocks.ts · claudeLineKeepsTurnRecords). A file that shrank,
// one whose end is no longer where it was (`edge`), one that grew by more than
// KEPT_GROWTH_MAX_BYTES, a line that cannot be read: none of them stands.
//
// ONLY CLAUDE'S. A Codex rollout can carry on from another file, which is read
// with it and listed nowhere this looks (codex-lineage.ts), and all the other
// harnesses' transcripts on that Mac were under a hundredth of the bytes: their
// turns are read from the transcripts at every ask, as before.
//
// A LONGER FILE IS ASKED AGAIN WHETHER ITS LAST TURN IS OVER. That one answer
// is read from a window measured back from the END of the file, and is not
// read at all once the turn's own records pass 8 MiB (stream-finality.ts): so
// it can change with the length alone, by records that say nothing. The kept
// answer notes which block was asked about and how many bytes it spanned; when
// a transcript grew the same question is put again with the span it has now
// (one bounded read of the file's end), and the kept answer stands only if it
// is answered as it was.
//
// THIS IS NOT A SECOND COPY OF THE CONVERSATION that anything is joined to or
// numbered by. The transcripts stay the only authority (main/stream.ts). A
// kept answer is used whole or thrown away, is never edited, carries no mark
// (a title and a read are attached as it is answered), and deleting the
// directory costs one read of each transcript and nothing else.
//
// THE FILE IS TWO LINES: what the records were read from, then the records. An
// agent at work is asked about at every step and its kept answer never stands;
// only the first line is parsed to find that out, however long its history.
//
// AN ANSWER KEPT BY OTHER PARSERS IS NOT READ. A transcript at rest is not
// parsed again, so its kept answer would say what an older build made of it
// for as long as it rests. The build puts a digest of the code a turn record is
// made by into the daemon (scripts/turn-parsers-digest.mjs), each kept answer
// carries the digest it was made under, and one made under another is read
// from its transcripts again. Nobody has to remember that. What the digest
// cannot see is how an answer is put together and numbered
// (stream-adapters.ts, stream.ts, stream-materialise.ts): a change there
// raises KEPT_TURNS_VERSION.

import { createHash } from 'node:crypto'
import { mkdir, open, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { claudeLineKeepsTurnRecords } from '../shared/trace-blocks'
import type { TurnRecord } from '../shared/turn'
import { PRIVATE_DIR_MODE, PRIVATE_FILE_MODE } from './atomic-file'
import type { StreamChain, StreamFile } from './stream-chain'
import type { TraceKind } from './trace'

/** 1 (2026-12-25): the records GET /turns answers, without their marks. */
export const KEPT_TURNS_VERSION = 1

declare const __COOKREW_TURN_PARSERS__: string | undefined

/** The digest of the parsers this daemon was built with, or 'source' where
 *  nothing was built (a test, a daemon run from its sources). */
export const KEPT_TURNS_PARSERS: string =
  typeof __COOKREW_TURN_PARSERS__ === 'string' ? __COOKREW_TURN_PARSERS__ : 'source'

/** How much a transcript may have grown since its turns were kept and still be
 *  read to its end rather than read whole. Trailing records are a few KB. */
export const KEPT_GROWTH_MAX_BYTES = 1024 * 1024

/** A turn still open is kept only once its transcript has been quiet this
 *  long: an agent at work is asked about at every step, and its answer would
 *  be written each time to be wrong a second later. */
export const KEPT_QUIET_MS = 60_000

/** A kept answer nobody rewrote for this long is removed; the next ask reads
 *  the transcripts once. Its card is most likely gone. */
export const KEPT_MAX_AGE_MS = 30 * 24 * 3_600_000

/** How long after the first answer is kept the old ones are looked for. */
const SWEEP_AFTER_MS = 10 * 60_000

/** The last bytes of a transcript as it was kept: where its growth must begin. */
const EDGE_BYTES = 256

/** The words that turn keeping off (the same four as the stream adapters'). */
const OFF_WORDS = /^(0|off|false|no)$/i

/** COOKREW_KEPT_TURNS=0 answers every ask from the transcripts, as before. */
export function keptTurnsEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = env.COOKREW_KEPT_TURNS
  return raw === undefined || !OFF_WORDS.test(raw.trim())
}

/** One transcript of the chain, as it was when the records were read from it. */
interface KeptMember {
  /** Its place in the chain: the file, its parser, its session, how it was placed. */
  key: string
  file: string
  size: number
  mtimeMs: number
  /** A digest of its last EDGE_BYTES. */
  edge: string
}

/** A file's length and time, or null for one that is not there. */
interface FileSight {
  size: number
  mtimeMs: number
}

interface KeptOther {
  file: string
  sight: FileSight | null
}

/** The first line of a kept file: everything its records were read from. */
interface KeptTurns {
  version: number
  /** The parsers the records were made by (KEPT_TURNS_PARSERS). */
  parsers: string
  members: KeptMember[]
  /** The chain members reported missing, as one string. */
  missing: string
  /** Transcripts the index names that the chain no longer lists. */
  others: KeptOther[]
  /** The stream state file the records were numbered by. */
  state: FileSight | null
  total: number
  /** The stream's last block, and whether its turn was over. */
  tail: KeptTail | null
  tailFinal: boolean
}

/** The stream's last block, as the finality read was asked about it
 *  (stream-service.ts · tailState). */
export interface KeptTail {
  id: string
  file: string
  kind: TraceKind
  /** The harness wrote the end into the block itself (TraceBlock.final). */
  final: boolean
  /** The bytes of `file` the block spans (StreamTailResult.tailBytes), or null
   *  when the reader named none and the fixed window was read. */
  span: number | null
}

/** What the index said when the records were read. */
export interface KeptIndexFacts {
  /** Every transcript its rows name. */
  files: readonly string[]
  /** How far it has read, and in which transcript. */
  cursor: { file: string; byteOffset: number }
  total: number
}

export interface KeptTurnsDeps {
  dir: string
  /** The stream state file of a card (stream-state.ts), or null. */
  stateFileOf: (terminalId: string) => string | null
  /** The materialised index of a card, as it is now. */
  indexOf: (terminalId: string) => Promise<KeptIndexFacts>
  /** Whether a tail's turn is over, read with this span: the stream's own
   *  question (stream-finality.ts · tailIsFinal), put the way it puts it. */
  finalOf: (tail: KeptTail, span: number | undefined) => Promise<boolean>
  /** The parsers this daemon reads with. Default: the build's (KEPT_TURNS_PARSERS). */
  parsers?: string
  now?: () => number
  /** Runs `sweep` once, later. Injected so a test decides when. */
  later?: (sweep: () => void, ms: number) => void
}

/** The chain's transcripts as they were before an answer was read from them. */
export interface KeptSight {
  key: string
  files: FileSight[]
}

export interface KeptAnswer {
  total: number
  /** The last block as the stream's tail gave it, or null for a stream with none. */
  tail: KeptTail | null
  tailFinal: boolean
  records: TurnRecord[]
}

export interface KeptTurnsStore {
  /** The kept records of a card, when everything they were read from stands. */
  standing(terminalId: string, chain: StreamChain): Promise<TurnRecord[] | null>
  /** The transcripts as they are, taken BEFORE an answer is read from them.
   *  Null when the card's turns cannot be kept at all. */
  sight(terminalId: string, chain: StreamChain): Promise<KeptSight | null>
  /**
   * Keeps an answer read since `sight`, unless a transcript moved meanwhile.
   * `chainNow` is asked for the chain as it is after the read. Says whether it
   * was kept. Never throws, so a caller need not wait for it.
   */
  keep(terminalId: string, sight: KeptSight, chainNow: () => Promise<StreamChain>, answer: KeptAnswer): Promise<boolean>
  /** Resolves once no answer is being kept. */
  idle(): Promise<void>
}

/** The kept file of a card, or null for an id that cannot safely name one
 *  (the same refusal as stream-state.ts · streamStateFileFor). */
export function keptTurnsFileFor(terminalId: string, dir: string): string | null {
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(terminalId)) return null
  return path.join(dir, `${terminalId}.jsonl`)
}

async function sightOf(file: string): Promise<FileSight | null> {
  try {
    const info = await stat(file)
    return { size: info.size, mtimeMs: info.mtimeMs }
  } catch {
    return null
  }
}

function sameSight(a: FileSight | null, b: FileSight | null): boolean {
  if (a === null || b === null) return a === b
  return a.size === b.size && a.mtimeMs === b.mtimeMs
}

/** `length` bytes of a file from `start`, or null when they cannot all be read. */
async function readRange(file: string, start: number, length: number): Promise<Buffer | null> {
  if (length === 0) return Buffer.alloc(0)
  try {
    const handle = await open(file, 'r')
    try {
      const buffer = Buffer.alloc(length)
      const { bytesRead } = await handle.read(buffer, 0, length, start)
      return bytesRead === length ? buffer : null
    } finally {
      await handle.close()
    }
  } catch {
    return null
  }
}

const digestOf = (bytes: Buffer): string => createHash('sha1').update(bytes).digest('hex')

const memberKey = (ref: StreamFile): string =>
  [ref.file, ref.kind, ref.sessionId, ref.declared === true ? 'declared' : 'placed'].join('\u0000')

const chainKey = (chain: StreamChain): string => chain.files.map(memberKey).join('\u0001')

const missingKey = (chain: StreamChain): string =>
  chain.missing.map((one) => [one.file, one.sessionId, one.reason].join('\u0000')).join('\u0001')

/** Whether a card's turns can be kept at all: an id that names a file, and Claude's transcripts alone. */
const keepable = (terminalId: string, chain: StreamChain, dir: string): boolean =>
  keptTurnsFileFor(terminalId, dir) !== null && chain.files.every((ref) => ref.kind === 'claude')

/** What a standing transcript gained since its turns were kept. */
interface MemberSince {
  grew: boolean
  /** The bytes its last block's span grew by, summed as the reader sums them
   *  (trace.ts · tailLineBytesAfter): each line that is not empty, and its newline. */
  lineBytes: number
}

const AS_IT_WAS: MemberSince = { grew: false, lineBytes: 0 }

/** What one transcript gained since its turns were kept, or null when it no
 *  longer says what it said then. */
async function memberSince(held: KeptMember): Promise<MemberSince | null> {
  const now = await sightOf(held.file)
  if (now === null) return null
  if (now.size === held.size && now.mtimeMs === held.mtimeMs) return AS_IT_WAS
  // Only a transcript that GREW is worth a look: what Claude Code writes after
  // its last message is known. Anything else that changed is read again.
  const grown = now.size - held.size
  if (grown <= 0 || grown > KEPT_GROWTH_MAX_BYTES) return null
  const edge = Math.min(EDGE_BYTES, held.size)
  const bytes = await readRange(held.file, held.size - edge, edge + grown)
  if (bytes === null) return null
  // The end it had is still there: it was not cut back and written over.
  if (digestOf(bytes.subarray(0, edge)) !== held.edge) return null
  // A line still being written cannot be read yet, and a line that cannot be
  // read keeps nothing: so this waits for its end without looking for it.
  const lines = bytes.subarray(edge).toString('utf8').split('\n')
  if (!lines.every(claudeLineKeepsTurnRecords)) return null
  const lineBytes = lines.reduce((sum, line) => (line.length > 0 ? sum + Buffer.byteLength(line) + 1 : sum), 0)
  return { grew: true, lineBytes }
}

function isSight(value: unknown): value is FileSight | null {
  if (value === null) return true
  const one = value as Partial<FileSight> | undefined
  return typeof one?.size === 'number' && typeof one.mtimeMs === 'number'
}

function isTail(value: unknown): value is KeptTail | null {
  if (value === null) return true
  const one = value as Partial<KeptTail> | undefined
  return (
    typeof one?.id === 'string' &&
    typeof one.file === 'string' &&
    typeof one.kind === 'string' &&
    typeof one.final === 'boolean' &&
    (one.span === null || typeof one.span === 'number')
  )
}

/** A kept file's content, or null for anything these parsers did not write. */
function keptOf(text: string, parsers: string): KeptTurns | null {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return null
  }
  if (typeof raw !== 'object' || raw === null) return null
  const kept = raw as Partial<KeptTurns>
  if (kept.version !== KEPT_TURNS_VERSION || kept.parsers !== parsers) return null
  if (!Array.isArray(kept.members) || !Array.isArray(kept.others)) return null
  if (typeof kept.missing !== 'string' || typeof kept.total !== 'number' || !isSight(kept.state)) return null
  if (typeof kept.tailFinal !== 'boolean' || !isTail(kept.tail)) return null
  const members = kept.members.every(
    (one: Partial<KeptMember> | null) =>
      typeof one?.key === 'string' &&
      typeof one.file === 'string' &&
      typeof one.edge === 'string' &&
      typeof one.size === 'number' &&
      typeof one.mtimeMs === 'number'
  )
  const others = kept.others.every(
    (one: Partial<KeptOther> | null) => typeof one?.file === 'string' && isSight(one.sight)
  )
  return members && others ? (kept as KeptTurns) : null
}

/** Whether everything a kept answer was read from stands as it was. */
async function stands(
  kept: KeptTurns,
  stateFile: string | null,
  chain: StreamChain,
  finalOf: KeptTurnsDeps['finalOf']
): Promise<boolean> {
  if (kept.members.length !== chain.files.length || kept.missing !== missingKey(chain)) return false
  if (kept.members.some((held, at) => held.key !== memberKey(chain.files[at]))) return false
  if (!sameSight(kept.state, stateFile === null ? null : await sightOf(stateFile))) return false
  for (const other of kept.others) {
    if (!sameSight(other.sight, await sightOf(other.file))) return false
  }
  let grew = false
  let tailLineBytes = 0
  for (const held of kept.members) {
    const since = await memberSince(held)
    if (since === null) return false
    grew = grew || since.grew
    if (held.file === kept.tail?.file) tailLineBytes += since.lineBytes
  }
  if (!grew || kept.tail === null) return true
  // The end of a file moved: whether the last turn is over is read from a
  // window measured back from it, so that is asked again as the stream asks.
  const span = kept.tail.span === null ? undefined : kept.tail.span + tailLineBytes
  return (await finalOf(kept.tail, span)) === kept.tailFinal
}

/** The members as they are, when they are what `sight` saw and end on a whole line. */
async function membersOf(sight: KeptSight, chain: StreamChain): Promise<KeptMember[] | null> {
  const members: KeptMember[] = []
  for (const [at, ref] of chain.files.entries()) {
    const info = await sightOf(ref.file)
    // It moved while it was read: what was read is not what is there.
    if (!sameSight(info, sight.files[at] ?? null) || info === null) return null
    const edge = Math.min(EDGE_BYTES, info.size)
    const bytes = await readRange(ref.file, info.size - edge, edge)
    if (bytes === null) return null
    // A transcript that ends inside a line is being written right now, and
    // what is written next would begin in the middle of a record.
    if (edge > 0 && bytes[edge - 1] !== 0x0a) return null
    members.push({ key: memberKey(ref), file: ref.file, ...info, edge: digestOf(bytes) })
  }
  return members
}

/** The records of a kept file's second line, or null for anything that is not a list. */
function recordsOf(text: string): TurnRecord[] | null {
  try {
    const records: unknown = JSON.parse(text)
    return Array.isArray(records) ? (records as TurnRecord[]) : null
  } catch {
    return null
  }
}

/** Written beside the file and moved over it, so a reader never sees half of one. */
async function writeKept(file: string, tmp: string, kept: KeptTurns, records: readonly TurnRecord[]): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true, mode: PRIVATE_DIR_MODE })
  try {
    // JSON has no line break of its own: the first one in the file parts the two.
    await writeFile(tmp, `${JSON.stringify(kept)}\n${JSON.stringify(records)}`, { mode: PRIVATE_FILE_MODE })
    await rename(tmp, file)
  } catch (error) {
    await rm(tmp, { force: true })
    throw error
  }
}

/** The transcripts the index names that the chain no longer lists, as they are. */
async function othersOf(index: KeptIndexFacts, chain: StreamChain): Promise<KeptOther[]> {
  const listed = new Set(chain.files.map((ref) => ref.file))
  const others: KeptOther[] = []
  for (const other of index.files) {
    if (!listed.has(other)) others.push({ file: other, sight: await sightOf(other) })
  }
  return others
}

export function createKeptTurns(deps: KeptTurnsDeps): KeptTurnsStore {
  const now = deps.now ?? Date.now
  const parsers = deps.parsers ?? KEPT_TURNS_PARSERS
  const later =
    deps.later ??
    ((sweep: () => void, ms: number): void => {
      setTimeout(sweep, ms).unref?.()
    })
  let writes = 0
  let sweepAsked = false
  const keeping = new Set<Promise<boolean>>()

  const keepNow = async (
    terminalId: string,
    sight: KeptSight,
    chainNow: () => Promise<StreamChain>,
    answer: KeptAnswer
  ): Promise<boolean> => {
    try {
      const file = keptTurnsFileFor(terminalId, deps.dir)
      if (file === null) return false
      const chain = await chainNow()
      if (chainKey(chain) !== sight.key) return false
      const members = await membersOf(sight, chain)
      const newest = members?.[members.length - 1]
      if (members === null || newest === undefined) return false
      if (!answer.tailFinal && now() - newest.mtimeMs < KEPT_QUIET_MS) return false
      // The index the records were numbered by must have read the newest
      // transcript to the end it has now, and count what the answer counted.
      // An index a quarter second old (stream-service.ts · CHAIN_COALESCE_MS)
      // can be a turn behind the transcript the blocks came from.
      const index = await deps.indexOf(terminalId)
      if (index.total !== answer.total) return false
      if (index.cursor.file !== newest.file || index.cursor.byteOffset !== newest.size) return false
      const others = await othersOf(index, chain)
      const stateFile = deps.stateFileOf(terminalId)
      writes += 1
      const kept: KeptTurns = {
        version: KEPT_TURNS_VERSION,
        parsers,
        members,
        missing: missingKey(chain),
        others,
        state: stateFile === null ? null : await sightOf(stateFile),
        total: answer.total,
        tail: answer.tail,
        tailFinal: answer.tailFinal
      }
      await writeKept(file, `${file}.${process.pid}.${writes}.tmp`, kept, answer.records)
      if (!sweepAsked) {
        sweepAsked = true
        later(() => void sweepKeptTurns(deps.dir, now()), SWEEP_AFTER_MS)
      }
      return true
    } catch (error) {
      // Not kept: the next ask reads the transcripts, as this one did.
      console.error('kept turns: could not keep an answer:', error)
      return false
    }
  }

  return {
    async standing(terminalId, chain) {
      const file = keptTurnsFileFor(terminalId, deps.dir)
      if (file === null || !keepable(terminalId, chain, deps.dir)) return null
      let text: string
      try {
        text = await readFile(file, 'utf8')
      } catch {
        // Nothing kept yet is the usual first answer, not a failure.
        return null
      }
      const cut = text.indexOf('\n')
      const kept = cut < 0 ? null : keptOf(text.slice(0, cut), parsers)
      if (kept === null) return null
      try {
        if (!(await stands(kept, deps.stateFileOf(terminalId), chain, deps.finalOf))) return null
        return recordsOf(text.slice(cut + 1))
      } catch (error) {
        console.error('kept turns: could not tell whether they stand, reading the transcripts:', error)
        return null
      }
    },

    async sight(terminalId, chain) {
      if (!keepable(terminalId, chain, deps.dir)) return null
      const files: FileSight[] = []
      for (const ref of chain.files) {
        const info = await sightOf(ref.file)
        if (info === null) return null
        files.push(info)
      }
      return { key: chainKey(chain), files }
    },

    keep(terminalId, sight, chainNow, answer) {
      const kept = keepNow(terminalId, sight, chainNow, answer)
      keeping.add(kept)
      void kept.finally(() => keeping.delete(kept))
      return kept
    },

    async idle() {
      while (keeping.size > 0) await Promise.all([...keeping])
    }
  }
}

/** Removes the kept answers nobody rewrote for KEPT_MAX_AGE_MS, and what a
 *  write that was cut short left behind. Says how many files it removed. */
export async function sweepKeptTurns(dir: string, at: number, maxAgeMs = KEPT_MAX_AGE_MS): Promise<number> {
  let names: string[]
  try {
    names = await readdir(dir)
  } catch {
    return 0
  }
  let removed = 0
  for (const name of names) {
    if (!name.endsWith('.jsonl') && !name.endsWith('.tmp')) continue
    const file = path.join(dir, name)
    const info = await sightOf(file)
    if (info === null || at - info.mtimeMs < maxAgeMs) continue
    try {
      await rm(file, { force: true })
      removed += 1
    } catch (error) {
      console.error('kept turns: could not remove an old answer:', error)
    }
  }
  return removed
}
