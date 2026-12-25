// WHAT THE TRACE READER KEEPS OF THE FILES IT READ, AND WHEN IT LETS GO (trace.ts).
//
// A transcript read once is kept as its parsed blocks, so that the next ask
// reads only what the file gained. What is kept is bounded by a budget of
// bytes. Until 2026-12-25 the budget counted the FILE's bytes, as a stand-in
// for what an entry holds. Measured that day on this machine's transcripts,
// an entry held between 0.04% and 17% of a file of 14 MB or more (a 591 MB
// transcript: 0.26 MB), so the stand-in was wrong by up to three orders of
// magnitude: one large transcript filled the budget alone, was let go 15 s
// after it was last asked for, and was read and parsed whole again at the
// next ask (1 to 2.4 s of the main thread for that one). The budget now
// counts what an entry HOLDS, by a walk of its blocks (heldBytes): the 77
// transcripts written here within three days are 1,510 MB of files and 32 MB
// of blocks, and all of them stay.
//
// WHICH ENTRY GOES WHEN THE BUDGET IS FULL. Until 2026-12-25 it was the one
// asked for longest ago. With a phone's feed asking for every agent's history
// the entries no longer fitted, and the ones let go were as often as not the
// largest transcripts: 267 files read whole a second time in twenty minutes of
// one run, 4,946 MB of them. An entry of a large transcript frees little and
// costs seconds to read again; one of a small transcript frees as much and
// costs milliseconds. So the entry that goes is the one that is cheapest to
// read again for what it frees (evictCheapest, rereadWorth).

/** Cap on the per-file memos that are derived from the blocks (indexes, segments). */
export const TRACE_FILE_MEMO_CAP = 128

/**
 * How many files' blocks are kept. The budget below is what bounds the heap;
 * this bounds the bookkeeping, far above the transcripts one machine has in
 * use (76 written within three days, 2026-12-25).
 */
export const TRACE_BLOCK_FILES_CAP = 512

/**
 * The budget across cached files, in bytes HELD (heldBytes). A cached entry
 * used to retain the LINES of the whole file (2,102 MB of heap for 1.5 GB of
 * transcripts); since 2026-10-30 it keeps the parsed blocks and counts only.
 * Every transcript written on this machine within three days held 32 MB
 * together (28 MB of heap, for 1,510 MB of files). A phone's feed asks for the
 * history of every agent it lists, old ones too: about 204 transcripts in one
 * run of twenty minutes, at half a megabyte held each. 128 MB holds those with
 * a quarter to spare.
 */
export const TRACE_MEMO_BYTE_BUDGET = 128 * 1024 * 1024

/**
 * The newest entries always survive the budget, so the worst case is
 * max(TRACE_MEMO_BYTE_BUDGET, keepNewest × the largest entry). The budget
 * binds in the typical case; the floor exists because evicting a live polled
 * file would turn every rail tick into a full re-read of the biggest file on
 * the machine, the exact O(n²) this cache prevents.
 */
export const TRACE_MEMO_KEEP_NEWEST = 3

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
export const TRACE_MEMO_MIN_RESIDENCY_MS = 15_000

export interface MemoEvictionPolicy {
  maxCount: number
  maxBytes: number
  keepNewest: number
}

/** The block cache's own policy; a test gives a small one. */
export interface BlockMemoPolicy extends MemoEvictionPolicy {
  minResidencyMs: number
}

export const BLOCK_MEMO_POLICY: BlockMemoPolicy = {
  maxCount: TRACE_BLOCK_FILES_CAP,
  maxBytes: TRACE_MEMO_BYTE_BUDGET,
  keepNewest: TRACE_MEMO_KEEP_NEWEST,
  minResidencyMs: TRACE_MEMO_MIN_RESIDENCY_MS
}

/**
 * Evict oldest-first (Map insertion order is the recency order — setters
 * refresh by delete+set) until the map fits both the count cap and the byte
 * budget, but never below keepNewest entries and never past a pinned entry:
 * order IS recency, so a pinned oldest means everything newer is pinned
 * harder — stop and accept the overrun. Returns how many were evicted.
 * Pure — unit-tested.
 */
export function evictOverBudget<V>(
  map: Map<string, V>,
  sizeOf: (value: V) => number,
  policy: MemoEvictionPolicy,
  pinned?: (value: V) => boolean
): number {
  let total = 0
  let evicted = 0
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
    evicted += 1
  }
  return evicted
}

/**
 * What keeping an entry is worth for each byte it holds: the bytes of its
 * file, which a second read would read and parse again.
 */
export function rereadWorth(fileBytes: number, heldBytes: number): number {
  return Math.max(0, fileBytes) / Math.max(1, heldBytes)
}

/**
 * Let go of the entries that are cheapest to read again for what they free,
 * until the map fits the count cap and the byte budget: lowest worth first,
 * the one asked for longer ago of two equals. Never one of the newest
 * `keepNewest`, never a pinned one: what is left over the budget stays.
 *
 * `worthOf` is the entry's standing as its holder gave it when it was last
 * asked for: `floor` + rereadWorth, where `floor` is what this returned at the
 * last eviction (GreedyDual-Size). Everything asked for since stands on that
 * floor, so an entry nobody asks for again sinks below the ones that came
 * after it and goes in its turn, however much its file would cost.
 *
 * Returns how many went and the worth of the last, null when none did.
 */
export function evictCheapest<V>(
  map: Map<string, V>,
  sizeOf: (value: V) => number,
  worthOf: (value: V) => number,
  policy: MemoEvictionPolicy,
  pinned?: (value: V) => boolean
): { evicted: number; floor: number | null } {
  let total = 0
  for (const value of map.values()) total += sizeOf(value)
  const over = (): boolean => map.size > policy.maxCount || total > policy.maxBytes
  if (!over() || map.size <= policy.keepNewest) return { evicted: 0, floor: null }
  // Map order is recency: the last `keepNewest` are the newest. The sort is
  // stable, so two of one worth go in that order too.
  const candidates = [...map.entries()]
    .slice(0, map.size - policy.keepNewest)
    .filter(([, value]) => pinned?.(value) !== true)
    .sort((a, b) => worthOf(a[1]) - worthOf(b[1]))
  let evicted = 0
  let floor: number | null = null
  for (const [key, value] of candidates) {
    if (!over()) break
    total -= sizeOf(value)
    map.delete(key)
    evicted += 1
    floor = worthOf(value)
  }
  return { evicted, floor }
}

/** A string's header, an object's, and the slot that points at either. */
const STRING_BYTES = 24
const OBJECT_BYTES = 32
const SLOT_BYTES = 8

/**
 * Roughly what a parsed value holds in the heap. Two bytes a character: a
 * string with one character outside Latin-1 is stored that way, and so is
 * every cut preview (it ends in "…"). A number or a boolean lives in its slot.
 * Measured against the heap on thirteen transcripts of 3.5 to 591 MB
 * (2026-12-25): between 0.5 and 1.5 of what the heap gained, and 1.15 of it
 * for 77 transcripts together.
 *
 * Only for values without a cycle: what a parser made of JSON lines.
 */
export function heldBytes(value: unknown): number {
  if (typeof value === 'string') return STRING_BYTES + 2 * value.length
  if (value === null || typeof value !== 'object') return 0
  let bytes = OBJECT_BYTES
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) bytes += SLOT_BYTES + heldBytes(value[i])
    return bytes
  }
  const record = value as Record<string, unknown>
  for (const key in record) bytes += SLOT_BYTES + heldBytes(record[key])
  return bytes
}

/** What an entry holds, and where its blocks were last walked to find out. */
export interface Held {
  /** What the budget counts: the last walk, and what the file gained since. */
  readonly bytes: number
  /** What the last walk of the blocks found. */
  readonly walked: number
  /** How much of the file had been read at that walk. */
  readonly walkedAt: number
}

/** A small entry is walked again once the file gained this much: its count is never further off. */
const REWALK_FLOOR_BYTES = 256 * 1024

/**
 * What an entry holds after a read. The blocks are walked at a first read,
 * and again once the file gained as much as the last walk found (or
 * REWALK_FLOOR_BYTES): a walk of every block at every append would cost a
 * long transcript milliseconds per appended line. In between, what the file
 * gained counts as held in full, twice over as characters; that is more than
 * a parser ever keeps of it, and the next walk says how much it was.
 * `beside` is held next to the blocks (the half-written last line).
 */
export function heldAfter(before: Held | undefined, blocks: unknown, bytesRead: number, beside: number): Held {
  if (before !== undefined) {
    const gained = bytesRead - before.walkedAt
    if (gained >= 0 && 2 * gained <= Math.max(REWALK_FLOOR_BYTES, before.walked)) {
      return { bytes: before.walked + 2 * gained + beside, walked: before.walked, walkedAt: before.walkedAt }
    }
  }
  const walked = heldBytes(blocks)
  return { bytes: walked + beside, walked, walkedAt: bytesRead }
}

/** What the block cache holds and what its misses cost, for GET /api/health. */
export interface TraceMemoStats {
  /** Files whose blocks are kept, what they hold, and the bytes of those files. */
  readonly files: number
  readonly heldBytes: number
  readonly fileBytes: number
  /** Files read and parsed whole in this run, and their bytes. */
  readonly wholeReads: number
  readonly wholeReadBytes: number
  /** Of those, files that had been read whole before in this run: what letting go cost. */
  readonly rereads: number
  readonly rereadBytes: number
  /** Entries let go to fit the budget or the cap. */
  readonly evictions: number
  /** Files gone on with from a kept document instead (kept-documents.ts), and the bytes of them not read for it. */
  readonly keptLoads: number
  readonly keptLoadBytes: number
  /** Documents written for the next daemon, and their bytes. */
  readonly keptWrites: number
  readonly keptWriteBytes: number
}

/** How many files' names are remembered to tell a second whole read from a first. */
const READ_BEFORE_MAX = 4096

/** Counts whole reads, and which of them were of a file read whole before. */
export class WholeReads {
  private readonly before = new Set<string>()
  private reads = 0
  private readBytes = 0
  private again = 0
  private againBytes = 0

  read(file: string, bytes: number): void {
    this.reads += 1
    this.readBytes += bytes
    if (this.before.has(file)) {
      this.again += 1
      this.againBytes += bytes
      return
    }
    this.before.add(file)
    if (this.before.size > READ_BEFORE_MAX) this.before.delete(this.before.values().next().value as string)
  }

  counts(): Pick<TraceMemoStats, 'wholeReads' | 'wholeReadBytes' | 'rereads' | 'rereadBytes'> {
    return { wholeReads: this.reads, wholeReadBytes: this.readBytes, rereads: this.again, rereadBytes: this.againBytes }
  }
}
