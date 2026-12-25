// THE OLD STORE, READ-ONLY (one-stream T4, 2026-09-07).
//
// ~/.cookrew/turns/<terminalId>.jsonl was a second copy of every conversation:
// 34 MB over 279 files, with tail overlays, a fold worker, a rebuild and a
// renumbering ledger stacked on top of it to keep the copy agreeing with the
// source. The design (docs/site/one-stream-2026-09-07.html) names that copy as
// the cause of every checkpoint incident this codebase has had — the 400+
// checkpoints that went unaddressable at a compact, the cap that deleted
// history on 2026-09-06, the phantom rail rows the renderer clamped around —
// and T4 stops writing it.
//
// WHAT IS LEFT, AND WHY IT IS LEFT. The design's migration step 2, verbatim:
// "the old store is kept read-only for one release under the same path, and
// the old routes keep answering from it behind a flag, so a regression is a
// flag flip, not a restore." COOKREW_STREAM_ADAPTERS=0 sends /turns, /latest
// and the three /trace routes back through this reader
// (stream-adapters.ts documents the rollback). T5 retires it.
//
// SO THERE IS NO WRITER HERE AT ALL, and that is enforced by absence rather
// than by a comment: scheduleSave, scheduleDelta, flush, writeAll, the tail
// overlay append, the bounded fold and its worker, the write-generation
// counter and the directory-fsync debt are gone with the copy they defended.
// A PTY-scraped agent still has no transcript to derive from and still needs
// its history persisted — that is scrape-history.ts, one small append-only
// writer with one job, never reached for a 'file' or 'door' card.
//
// IT STILL READS OVERLAYS. The ledgers ON DISK are full of the old writer's
// `{"__tail":true,"supersedes":<index>,…}` lines, meaning "the newest version
// of checkpoint <index> is this one". Last-wins per index. Deleting the parser
// with the writer would have blanked the tail of every ledger the rollback
// path reads — which is the one job this module still has.
//
// EVERY CACHE IS STAT-VALIDATED, and that is a change. The old caches were
// write-through: this process was the only writer, so what it had written was
// what the file held. It is not the only writer any more (scrape-history.ts
// is, and a repair tool may be), so `hot` and `all` now re-read whenever the
// file's size/mtime/inode has moved. A stat is microseconds; a wrong answer
// about an agent's history is the thing this whole phase exists to remove.

import { existsSync, promises as fsp, readFileSync, readdirSync, statSync, unlinkSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import { cookrewHome } from './cookrew-home'
import { readFileLines } from './file-lines'
import { mergeAnnotation, type TurnRecord } from '../shared/turn'
import { AnnotationStore } from './turn-annotations'
import { readMarks } from './marks'
import { checkpointIdentity } from '../shared/session-turns'
import { ledgerWrites, ledgersWrittenSince, noteLedgerWrite } from './ledger-writes'

/**
 * How many terminals' ledgers load() keeps parsed in its LRU (see `hot`).
 *
 * Sized for the agents actually taking turns — deliberately not for a board or
 * search sweep, whose one-shot pass over every agent must not leave a full copy
 * of every ledger resident. loadAll has its own cache for that.
 */
const HOT_LEDGERS = 8

/** Byte-exact prefix of every overlay line the retired writer produced. */
const TAIL_MARKER_PREFIX = '{"__tail":true,"supersedes":'

/**
 * Recognize an overlay line, recovering the EXACT record line it carries —
 * '{' plus everything past the marker — and the index it supersedes. Null for
 * a plain record line, or for anything not in that writer's canonical shape.
 */
function parseOverlay(raw: string): { supersedes: number; line: string } | null {
  if (!raw.startsWith(TAIL_MARKER_PREFIX)) return null
  const comma = raw.indexOf(',', TAIL_MARKER_PREFIX.length)
  if (comma === -1) return null
  const digits = raw.slice(TAIL_MARKER_PREFIX.length, comma)
  if (!/^\d+$/.test(digits)) return null
  return { supersedes: Number(digits), line: `{${raw.slice(comma + 1)}` }
}

/** Shape check for records read back from disk (files are user-editable). */
function isTurnRecord(value: unknown): value is TurnRecord {
  const r = value as TurnRecord
  return (
    typeof r === 'object' &&
    r !== null &&
    typeof r.index === 'number' &&
    typeof r.prompt === 'string' &&
    typeof r.reply === 'string' &&
    typeof r.startedAt === 'number' &&
    typeof r.endedAt === 'number'
  )
}

/**
 * How often the app walks every ledger file whoever wrote it. This process's
 * own writes are seen at once (ledger-writes.ts); this bounds how late a repair
 * tool's is. Same reasoning, same number as the dials' TUNING_REFRESH_MS.
 */
export const LEDGER_RECHECK_MS = 30_000

export interface TurnStoreOptions {
  /** Trust the last whole walk for this long; 0 (the default) stats every file on every loadAll. */
  recheckMs?: number
}

/** Agents whose files are looked at together by the background recheck: a few dozen stats, then the loop's turn. */
const RECHECK_AT_ONCE = 16

/** A file's stamp off the main thread, in stampOf's own words. */
const stampAsync = async (file: string): Promise<string> => {
  try {
    const stat = await fsp.stat(file)
    return `${stat.size}:${stat.mtimeMs}:${stat.ino}`
  } catch {
    return 'absent'
  }
}

/** A parsed ledger plus the stat it was taken at. */
interface CachedLedger {
  records: TurnRecord[]
  stamp: string
}

export class TurnStore {
  /**
   * Cached LOGICAL record count per terminal, keyed alongside the stamp it was
   * measured at. count() is polled by the activity projection, and a
   * synchronous reparse of an uncapped ledger per poll is what the cache
   * exists to avoid.
   */
  private counts = new Map<string, { count: number; stamp: string }>()

  /** Per-terminal LRU of parsed ledgers, each with the stat it came from. */
  private hot = new Map<string, CachedLedger>()

  /** Whole-ledger cache for loadAll(), UNBOUNDED and stat-validated per call. */
  private all = new Map<string, CachedLedger>()

  /** The last loadAll answer, the writes it had seen, and when every file was last looked at. */
  private walked: { answer: Map<string, TurnRecord[]>; writes: number; at: number } | null = null

  private readonly recheckMs: number
  private rechecking = false
  /** The pre-JSONL files' stamps as the last recheck saw them: they have no entry in `all`. */
  private legacyStamps = new Map<string, string>()

  /**
   * The ledger file as it stood when this store last read it —
   * `size:mtimeMs:ino`. Never evicted: `hot` is LRU-bounded for memory, and
   * viewIsStale's answer must not change because a cache was trimmed.
   */
  private fileStamps = new Map<string, string>()

  /**
   * Cookrew's own fields (title / seenAt / scrollLine) live in a sidecar
   * instead of on the conversation lines. A STORAGE split only: records come
   * back out whole, so nothing above this class can tell.
   */
  private annotations: AnnotationStore

  /**
   * Where the annotations went. Exposed so the one invariant that matters can
   * be asserted rather than assumed: this path is NEVER inside `dir`.
   */
  readonly annotationsDir: string

  /**
   * The marks ledger (marks.ts), keyed by a checkpoint's identity, not its index: the durable
   * home of a read since T4. hydrate takes a read from it when the annotation lost one.
   */
  readonly marksDir: string

  /**
   * `annotationsDir` defaults to a SIBLING of the turns directory, never a
   * child of it. The ledger is derived and documented as safe to delete, so
   * anything a transcript cannot regenerate has to live where `rm -rf <turns>`
   * cannot reach it.
   */
  constructor(
    /** Public so the one remaining writer (scrape-history.ts) can be built
     *  over the SAME two directories rather than re-deriving them. */
    readonly dir = path.join(cookrewHome(), 'turns'),
    annotationsDir = path.resolve(dir, '..', 'checkpoint-annotations'),
    marksDir = path.resolve(dir, '..', 'marks'),
    options: TurnStoreOptions = {}
  ) {
    this.recheckMs = options.recheckMs ?? 0
    this.annotationsDir = annotationsDir
    this.marksDir = marksDir
    this.annotations = new AnnotationStore(annotationsDir)
  }

  private safeId(terminalId: string): string {
    return terminalId.replace(/[^a-zA-Z0-9_-]/g, '')
  }

  fileFor(terminalId: string): string {
    return path.join(this.dir, `${this.safeId(terminalId)}.jsonl`)
  }

  /** Pre-JSONL format: one pretty-printed array per terminal. */
  private legacyFileFor(terminalId: string): string {
    return path.join(this.dir, `${this.safeId(terminalId)}.json`)
  }

  /**
   * A stat-shaped fingerprint of the ledger file — size, mtime and inode.
   * Never a read, never a parse. 'absent' when there is no file, which is a
   * value like any other: it changes the moment one appears.
   */
  private stampOf(terminalId: string): string {
    try {
      const stat = statSync(this.fileFor(terminalId))
      return `${stat.size}:${stat.mtimeMs}:${stat.ino}`
    } catch {
      return 'absent'
    }
  }

  /**
   * Put Cookrew's fields back on the conversation records — the read half of
   * the storage split. The annotation wins where it has a value, but a record
   * keeps anything the annotation lacks, so a file written BEFORE the split
   * (title/seenAt still inline) reads back unchanged.
   */
  private hydrate(terminalId: string, records: TurnRecord[]): TurnRecord[] {
    const byIndex = this.annotations.load(this.safeId(terminalId))
    const merged = byIndex.size === 0 ? records : records.map((record) => mergeAnnotation(record, byIndex.get(record.index)))
    return this.withMarkedReads(terminalId, merged)
  }

  /**
   * A READ IS NEVER LOST BY A REWRITE (owner 12-10: "我每次mark read你下次重启还出现").
   * The index-keyed annotations are rebuilt from records on a full save, and a read the
   * records did not carry at that moment is dropped: on 12-10, 1,737 of the 3,606 reads in
   * the marks ledger were missing there, and an agent whose LAST reply lost its read came
   * back unread on every restart. The marks ledger, keyed by the checkpoint's identity, is
   * appended to on every read and never rebuilt; a record without seenAt takes it from there.
   */
  private withMarkedReads(terminalId: string, records: TurnRecord[]): TurnRecord[] {
    if (!records.some((record) => record.seenAt === undefined)) return records
    let marks: ReturnType<typeof readMarks>
    try {
      marks = readMarks(this.safeId(terminalId), { dir: this.marksDir })
    } catch {
      return records
    }
    if (marks.size === 0) return records
    return records.map((record) => {
      if (record.seenAt !== undefined) return record
      const seenAt = marks.get(checkpointIdentity({ index: record.index, prompt: record.prompt, uuid: record.uuid }))?.seenAt
      return seenAt === undefined ? record : { ...record, seenAt }
    })
  }

  /**
   * Read the lines file, dropping any line that will not parse — a single
   * corrupt line must not blank an agent's whole history. An overlay line
   * replaces the record it supersedes IN PLACE, so callers see the logical
   * history whatever mix of plain and overlay lines the file holds.
   */
  private readLines(file: string): TurnRecord[] {
    const records: TurnRecord[] = []
    const at = new Map<number, number>() // checkpoint index → position
    // A span at a time: an uncapped ledger past Node's string limit (about 512 MB) is never one string.
    for (const line of readFileLines(file)) {
      if (line.trim() === '') continue
      const overlay = parseOverlay(line)
      try {
        const parsed: unknown = JSON.parse(overlay?.line ?? line)
        if (!isTurnRecord(parsed)) continue
        const pos = overlay === null ? undefined : at.get(parsed.index)
        if (pos !== undefined) {
          records[pos] = parsed
          continue
        }
        at.set(parsed.index, records.length)
        records.push(parsed)
      } catch {
        // one bad line, not the file
      }
    }
    return records
  }

  /**
   * A legacy array file, READ ONLY.
   *
   * The old store converted these to JSONL on first touch and renamed the
   * original to `.migrated`. A read-only store cannot: converting is a write,
   * and this is the only copy of a history that predates the lines format. So
   * the array is parsed and returned as it stands, every time — the file is
   * small by construction (it predates the uncapped era) and there is nothing
   * left that would ever grow it.
   */
  private readLegacy(terminalId: string): TurnRecord[] | null {
    const legacy = this.legacyFileFor(terminalId)
    if (!existsSync(legacy)) return null
    try {
      const parsed: unknown = JSON.parse(readFileSync(legacy, 'utf8'))
      return Array.isArray(parsed) ? parsed.filter(isTurnRecord) : []
    } catch (error) {
      console.error('Failed to read the legacy turn history:', error)
      return null
    }
  }

  /** Remember a parse against the stat it came from, keeping the LRU bounded. */
  private warm(terminalId: string, records: TurnRecord[], stamp: string): void {
    this.fileStamps.set(terminalId, stamp)
    this.hot.delete(terminalId) // re-insert last: Map order is the LRU order
    this.hot.set(terminalId, { records, stamp })
    this.counts.set(terminalId, { count: records.length, stamp })
    while (this.hot.size > HOT_LEDGERS) {
      const oldest = this.hot.keys().next()
      if (oldest.done) break
      this.hot.delete(oldest.value)
    }
  }

  /**
   * The durable history for a terminal.
   *
   * SERVED FROM A STAT-VALIDATED CACHE. The read underneath is a full parse of
   * an uncapped ledger on the Electron main thread — measured at 64.7ms for
   * 5,000 records — and a caller that cannot trust its own copy has to ask
   * repeatedly. So the parse is skipped when the file is byte-for-byte the one
   * this store last read, and a stat is microseconds.
   *
   * A COPY is returned: callers keep and mutate what they get.
   */
  load(terminalId: string): TurnRecord[] {
    try {
      const file = this.fileFor(terminalId)
      if (!existsSync(file)) return this.readLegacy(terminalId) ?? []
      const stamp = this.stampOf(terminalId)
      const hot = this.hot.get(terminalId)
      if (hot && hot.stamp === stamp) {
        this.hot.delete(terminalId) // touch: re-insert last, so LRU order holds
        this.hot.set(terminalId, hot)
        return [...hot.records]
      }
      const records = this.hydrate(terminalId, this.readLines(file))
      this.warm(terminalId, records, stamp)
      return [...records]
    } catch (error) {
      console.error('Failed to load turn history:', error)
      return []
    }
  }

  /**
   * IS THIS STORE'S VIEW OF THE LEDGER STILL THE LEDGER? False means the file
   * is byte-for-byte the one it last read, so everything derived from it is
   * current. One stat, no parse.
   */
  viewIsStale(terminalId: string): boolean {
    const observed = this.fileStamps.get(terminalId)
    if (observed === undefined) return false
    return observed !== this.stampOf(terminalId)
  }

  /**
   * How many checkpoints this agent has, counted with the SAME recovery rules
   * readLines applies: a line that does not parse is dropped, a canonical
   * overlay supersedes an existing record without adding one. The count and
   * the reader must not use incompatible recovery rules — they diverged once,
   * on exactly the corruption this store promises to tolerate.
   */
  count(terminalId: string): number {
    const stamp = this.stampOf(terminalId)
    const cached = this.counts.get(terminalId)
    if (cached !== undefined && cached.stamp === stamp) return cached.count
    try {
      const file = this.fileFor(terminalId)
      if (!existsSync(file)) return this.readLegacy(terminalId)?.length ?? 0
      const count = this.readLines(file).length
      this.counts.set(terminalId, { count, stamp })
      return count
    } catch {
      return 0
    }
  }

  /**
   * The newest `n` checkpoints. Cards and the rail open on the recent end, so
   * attaching to a 5,000-turn agent hands back 200 records rather than all.
   */
  loadTail(terminalId: string, n: number): TurnRecord[] {
    const all = this.load(terminalId)
    return n >= all.length ? all : all.slice(all.length - n)
  }

  /**
   * Every agent's checkpoints, across every workspace — the board's ledger
   * layer and the corpus checkpoint search runs over.
   *
   * STAT-VALIDATED PER ENTRY rather than write-through. The old cache was
   * kept warm by this store's own flush, which was sound while this process
   * was the only writer; it is not any more (scrape-history.ts), so each
   * entry is re-read exactly when its file has moved.
   *
   * NOT ON EVERY CALL, in the app (recheckMs): "258 stats is under a
   * millisecond" was measured on an idle disk cache; on the owner's Mac the walk
   * is 4.7 ms, and the fleet feed asks for it several times a second for as long
   * as a phone or another desktop watches. A call re-reads the agents this
   * process wrote since the last one. Every recheckMs all the files are looked
   * at, BEHIND the answer (recheck): 0.3-0.6 s of main thread when the Mac was
   * busy and those thousand stats were cold. What it finds is in the next answer.
   *
   * READ ONLY: callers share the answer. The SAME Map comes back while nothing
   * moved, a new one when something did, so a caller may compare by identity.
   */
  loadAll(): Map<string, TurnRecord[]> {
    const held = this.walked
    const now = performance.now()
    if (held !== null && this.recheckMs > 0) {
      const due = now - held.at >= this.recheckMs
      if (due) void this.recheck()
      const at = due ? now : held.at
      const seen = ledgerWrites()
      if (seen === held.writes) {
        this.walked = { ...held, at }
        return held.answer
      }
      const answer = this.withRewritten(held.answer, ledgersWrittenSince(held.writes))
      this.walked = { answer, writes: seen, at }
      return answer
    }
    const seen = ledgerWrites()
    const answer = this.walkAll()
    this.walked = { answer, writes: seen, at: now }
    return answer
  }

  /** Look at every ledger off the main thread and name the agents whose files moved (ledger-writes.ts). Never throws. */
  private async recheck(): Promise<void> {
    if (this.rechecking) return
    this.rechecking = true
    try {
      const names = await fsp.readdir(this.dir)
      const lines = names.flatMap((name) => (name.endsWith('.jsonl') ? [name.slice(0, name.lastIndexOf('.'))] : []))
      const present = new Set(lines)
      for (const id of this.all.keys()) if (!present.has(id)) noteLedgerWrite(id)
      await this.inTurns(lines, async (id) => {
        const files = [this.fileFor(id), ...this.annotations.filesOf(this.safeId(id))]
        const stamp = (await Promise.all(files.map(stampAsync))).join('|')
        if (this.all.get(id)?.stamp !== stamp) noteLedgerWrite(id)
      })
      const legacy = names.flatMap((name) => (name.endsWith('.json') ? [name.slice(0, name.lastIndexOf('.'))] : []))
      await this.inTurns(legacy.filter((id) => !present.has(id)), async (id) => {
        const stamp = await stampAsync(this.legacyFileFor(id))
        if (this.legacyStamps.get(id) !== stamp) noteLedgerWrite(id)
        this.legacyStamps.set(id, stamp)
      })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.error('Failed to recheck the turn ledger:', error)
    } finally {
      this.rechecking = false
    }
  }

  private async inTurns(ids: readonly string[], look: (id: string) => Promise<void>): Promise<void> {
    for (let i = 0; i < ids.length; i += RECHECK_AT_ONCE) await Promise.all(ids.slice(i, i + RECHECK_AT_ONCE).map(look))
  }

  /** The held answer with these agents read again; the same Map when none of them moved. */
  private withRewritten(held: Map<string, TurnRecord[]>, ids: readonly string[]): Map<string, TurnRecord[]> {
    const moved = ids.flatMap((id) => {
      const file = this.fileFor(id)
      const records = this.forAll(id, existsSync(file), file)
      const before = held.get(id)
      return records === before || (records.length === 0 && before === undefined) ? [] : [{ id, records }]
    })
    if (moved.length === 0) return held
    const answer = new Map(held)
    for (const { id, records } of moved) {
      if (records.length > 0) answer.set(id, records)
      else answer.delete(id)
    }
    return answer
  }

  private walkAll(): Map<string, TurnRecord[]> {
    const answer = new Map<string, TurnRecord[]>()
    try {
      if (!existsSync(this.dir)) return answer
      for (const name of readdirSync(this.dir)) {
        const isLines = name.endsWith('.jsonl')
        const isLegacy = name.endsWith('.json')
        if (!isLines && !isLegacy) continue
        const terminalId = name.slice(0, name.lastIndexOf('.'))
        if (isLegacy && existsSync(this.fileFor(terminalId))) continue
        const records = this.forAll(terminalId, isLines, path.join(this.dir, name))
        // Terminals with no usable records are OMITTED — the board's ledger
        // layer relies on never having to filter empties itself.
        if (records.length > 0) answer.set(terminalId, records)
      }
    } catch (error) {
      console.error('Failed to walk the turn ledger:', error)
    }
    return answer
  }

  /** One loadAll entry, from the cache when its file has not moved. */
  private forAll(terminalId: string, isLines: boolean, file: string): TurnRecord[] {
    try {
      if (!isLines) return this.readLegacy(terminalId) ?? []
      // The sidecar too: marking a reply read writes seenAt there and leaves the ledger
      // as it was, and a ledger-only agent's replied -> idle is read from that seenAt.
      const stamp = `${this.stampOf(terminalId)}|${this.annotations.stamp(this.safeId(terminalId))}`
      const cached = this.all.get(terminalId)
      if (cached !== undefined && cached.stamp === stamp) return cached.records
      const records = this.hydrate(terminalId, this.readLines(file))
      this.all.set(terminalId, { records, stamp })
      return records
    } catch {
      return [] // one corrupt file, not the whole ledger
    }
  }

  /**
   * Drop a removed terminal's history file (node deletion).
   *
   * The ONE thing this module still changes on disk, and it is an erasure, not
   * a write: a deleted card's conversation copy has no owner and no reader,
   * and leaving it is residue rather than history. Nothing here can create or
   * extend a ledger.
   */
  remove(terminalId: string): void {
    this.counts.delete(terminalId)
    this.hot.delete(terminalId)
    this.all.delete(terminalId)
    this.fileStamps.delete(terminalId)
    this.annotations.remove(this.safeId(terminalId))
    try {
      for (const file of [this.fileFor(terminalId), this.legacyFileFor(terminalId)]) {
        if (existsSync(file)) unlinkSync(file)
      }
    } catch (error) {
      console.error('Failed to remove turn history:', error)
    } finally {
      noteLedgerWrite(this.safeId(terminalId))
    }
  }

  /** Bytes on disk for one agent — diagnostics for an uncapped history. */
  sizeOf(terminalId: string): number {
    try {
      const file = this.fileFor(terminalId)
      return existsSync(file) ? statSync(file).size : 0
    } catch {
      return 0
    }
  }
}
