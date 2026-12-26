// ONE FILE OF THE ACTIVITY LOG, BY THE TYPE OF EACH ROW.
//
// The log is read by type: the HITL bar asks for what agents changed, the
// handoffs for theirs, the Shelf for when each card was last touched. Nearly
// all of the log is rows nobody asks for that way (on the owner's Mac,
// 2026-12-26: 12.4 MB of 19.6 were one day's exceptions), and reading it was
// parsing every row: 85 ms for the first read after a start, and 15 ms for
// each one after, the live file being parsed whole again every time.
//
// So a file is taken in ONCE as where its rows are: each line's type is read
// off its first bytes, nothing is parsed, and its place goes on the list of
// its type. A read then parses the rows of the types it asks for, once, and
// the lists say their order. A file that grew is read from where it stood:
// the log is only ever appended to.

import { closeSync, fstatSync, openSync, readSync, statSync, type Stats } from 'node:fs'
import type { CookrewEvent } from './event-log'

/** Whether a read asks for rows of this type. */
export type Wanted = (type: string) => boolean

function isEvent(value: unknown): value is CookrewEvent {
  const e = value as CookrewEvent
  return (
    typeof e === 'object' &&
    e !== null &&
    typeof e.type === 'string' &&
    typeof e.entityId === 'string' &&
    typeof e.workspaceId === 'string' &&
    typeof e.timestamp === 'number'
  )
}

/** One JSONL line as an event, or null for an empty, torn or foreign line. */
export function parseLine(line: string): CookrewEvent | null {
  if (line.trim().length === 0) return null
  try {
    const parsed: unknown = JSON.parse(line)
    return isEvent(parsed) ? parsed : null
  } catch {
    return null // torn/corrupt line — skip
  }
}

/** How a line the log wrote begins: JSON.stringify puts an event's first key first. */
const HEAD = Buffer.from('{"type":"')
const QUOTE = 0x22
const NEWLINE = 0x0a
const BACKSLASH = 0x5c

/**
 * Where the type of the line at [start, end) closes, when the line begins as
 * the log writes one and the type is plain (no escape, nothing past ASCII):
 * the type is then the bytes between, as they stand. -1 for any other line.
 * Bytes are looked at one by one: 70,000 lines are taken in at a start, and a
 * call into the buffer for each cost more than the look (17 ms against 7).
 */
function plainTypeEnd(chunk: Buffer, start: number, end: number): number {
  if (end - start <= HEAD.length) return -1
  for (let i = 0; i < HEAD.length; i += 1) if (chunk[start + i] !== HEAD[i]) return -1
  for (let i = start + HEAD.length; i < end; i += 1) {
    const byte = chunk[i]
    if (byte === QUOTE) return i
    if (byte >= 0x80 || byte === BACKSLASH) return -1
  }
  return -1
}

/**
 * The type of a line that does not begin as the log writes one (another
 * writer's key order, a space, an escape in the type): it is parsed for it.
 * One that is no JSON object with a type has none, and is no row.
 */
function parsedType(chunk: Buffer, start: number, end: number): string | null {
  try {
    const parsed = JSON.parse(chunk.toString('utf8', start, end)) as { type?: unknown } | null
    return typeof parsed === 'object' && parsed !== null && typeof parsed.type === 'string' ? parsed.type : null
  } catch {
    return null
  }
}

function sameBytes(chunk: Buffer, a: number, b: number, length: number): boolean {
  for (let i = 0; i < length; i += 1) if (chunk[a + i] !== chunk[b + i]) return false
  return true
}

/** The rows of one type in one file, in the file's order. */
interface TypeRows {
  readonly type: string
  /** Where each row begins in the file. */
  readonly at: number[]
  /** How many bytes each is. */
  readonly size: number[]
  /** The rows parsed so far, from the first: null where the line is no event. */
  readonly rows: Array<CookrewEvent | null>
  /** A read asked for this type: what the file gains of it is parsed as it is taken in. */
  hot: boolean
}

const SHARED_FIELDS = ['type', 'entityId', 'entityName', 'workspaceId', 'workspaceName', 'actor'] as const

/** How much of a file's beginning tells it from another file that got its inode's number. */
const HEAD_BYTES = 64

function isMissing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException)?.code === 'ENOENT'
}

function readFrom(fd: number, from: number, length: number): Buffer {
  const chunk = Buffer.allocUnsafe(Math.max(0, length))
  let got = 0
  while (got < chunk.length) {
    const n = readSync(fd, chunk, got, chunk.length - got, from + got)
    if (n <= 0) break
    got += n
  }
  return got < chunk.length ? chunk.subarray(0, got) : chunk
}

export class IndexedFile {
  /** The name the file was last found under: a rotation renames it. */
  path = ''
  /** The file's length and time when it was last read. */
  size = 0
  mtimeMs = 0
  /** How far it is taken in: whole lines only. */
  private bytes = 0
  /** What stands after the last whole line: a write another process is in the middle of. */
  private tail = ''
  private head: Buffer = Buffer.alloc(0)
  private readonly types = new Map<string, TypeRows>()
  /** One copy of each repeated string: types, ids and names recur on nearly every row. */
  private readonly strings = new Map<string, string>()

  private constructor(readonly ino: number) {}

  /**
   * The file under `name` as it stands now: the one already held when it has
   * not changed, that one read on from where it stood when it grew, else read
   * from its start. What is read is read through one open file, so a rename
   * under way cannot mix two files. Null when there is no such file.
   */
  static at(name: string, known: readonly IndexedFile[], wanted: Wanted): IndexedFile | null {
    let stat: Stats
    try {
      stat = statSync(name)
    } catch (error) {
      if (!isMissing(error)) console.error('Event log stat failed:', error)
      return null
    }
    const same = known.find((file) => file.standsAs(stat))
    if (same !== undefined) {
      same.path = name
      return same
    }
    let fd: number | null = null
    try {
      fd = openSync(name, 'r')
      const opened = fd
      // The name may have gone to another file since the look above: the open one is what is read.
      const now = fstatSync(opened)
      const grown = known.find((file) => file.ino === now.ino && now.size > file.size && file.beginsAs(opened))
      const file = grown ?? new IndexedFile(now.ino)
      file.readOn(opened, now, wanted)
      file.path = name
      return file
    } catch (error) {
      if (!isMissing(error)) console.error('Event log read failed:', error)
      return null
    } finally {
      if (fd !== null) closeSync(fd)
    }
  }

  /** The file as it was last read: the same inode, length and time. */
  private standsAs(stat: Stats): boolean {
    return this.ino === stat.ino && this.size === stat.size && this.mtimeMs === stat.mtimeMs
  }

  /** The open file begins with the bytes this one began with. */
  private beginsAs(fd: number): boolean {
    return this.head.length > 0 && readFrom(fd, 0, this.head.length).equals(this.head)
  }

  private readOn(fd: number, stat: Stats, wanted: Wanted): void {
    const from = this.bytes
    const chunk = readFrom(fd, from, stat.size - from)
    if (from === 0) this.head = Buffer.from(chunk.subarray(0, Math.min(HEAD_BYTES, chunk.length)))
    const taken = this.take(chunk, from, wanted)
    this.bytes = from + taken
    this.tail = taken < chunk.length ? chunk.toString('utf8', taken) : ''
    this.size = from + chunk.length
    this.mtimeMs = stat.mtimeMs
  }

  private listOf(type: string): TypeRows {
    const held = this.types.get(type)
    if (held !== undefined) return held
    const list: TypeRows = { type, at: [], size: [], rows: [], hot: false }
    this.types.set(type, list)
    return list
  }

  /** Put each whole line of `chunk` on the list of its type. Returns how many bytes those lines are. */
  private take(chunk: Buffer, base: number, wanted: Wanted): number {
    let start = 0
    // Rows of one type come in runs: the last line's type, as its bytes, and that type's list.
    let last: TypeRows | null = null
    let lastAt = 0
    let lastLength = 0
    for (;;) {
      const end = chunk.indexOf(NEWLINE, start)
      if (end === -1) return start
      let list: TypeRows | null = null
      const close = plainTypeEnd(chunk, start, end)
      if (close !== -1) {
        const from = start + HEAD.length
        if (last === null || close - from !== lastLength || !sameBytes(chunk, lastAt, from, lastLength)) {
          last = this.listOf(chunk.toString('latin1', from, close))
          lastAt = from
          lastLength = close - from
        }
        list = last
      } else if (end > start) {
        const type = parsedType(chunk, start, end)
        if (type !== null) list = this.listOf(type)
      }
      if (list !== null) {
        const parsed = list.rows.length === list.at.length
        list.at.push(base + start)
        list.size.push(end - start)
        // The bytes are at hand: a type some read asks for is parsed now, not read from the disk again.
        if (parsed && (list.hot || wanted(list.type))) {
          list.hot = true
          list.rows.push(this.rowOf(chunk.toString('utf8', start, end), list.type))
        }
      }
      start = end + 1
    }
  }

  /**
   * A line as the row a read is given: an event of the type its line began
   * with, its repeated strings shared. The row's key set is exactly what
   * JSON.parse produced.
   */
  private rowOf(line: string, type: string): CookrewEvent | null {
    const event = parseLine(line)
    // A line that names its type twice is no row the log ever wrote.
    if (event === null || event.type !== type) return null
    const row: Record<string, unknown> = { ...event }
    for (const field of SHARED_FIELDS) {
      const value = row[field]
      if (typeof value !== 'string') continue
      const known = this.strings.get(value)
      if (known === undefined) this.strings.set(value, value)
      else row[field] = known
    }
    return row as unknown as CookrewEvent
  }

  /**
   * Parse what these lists hold unparsed, in one read of the file. A read that
   * fails (the name went to another file meanwhile) leaves them as they are:
   * this read answers without those rows, and the next one finds the file
   * where it is by then.
   */
  private parse(lists: readonly TypeRows[]): void {
    const open = lists.filter((list) => list.rows.length < list.at.length)
    if (open.length === 0) return
    const from = Math.min(...open.map((list) => list.at[list.rows.length]))
    const to = Math.max(...open.map((list) => list.at[list.at.length - 1] + list.size[list.size.length - 1]))
    let fd: number | null = null
    try {
      fd = openSync(this.path, 'r')
      if (fstatSync(fd).ino !== this.ino || !this.beginsAs(fd)) throw new Error('the file under the name is another one')
      const chunk = readFrom(fd, from, to - from)
      if (chunk.length < to - from) throw new Error('the file is shorter than it was')
      for (const list of open) {
        for (let i = list.rows.length; i < list.at.length; i += 1) {
          const start = list.at[i] - from
          list.rows.push(this.rowOf(chunk.toString('utf8', start, start + list.size[i]), list.type))
        }
        list.hot = true
      }
    } catch (error) {
      if (!isMissing(error)) console.error('Event log read failed:', error)
    } finally {
      if (fd !== null) closeSync(fd)
    }
  }

  /** The file's rows of the wanted types, newest first. */
  *newestFirst(wanted: Wanted): Generator<CookrewEvent> {
    if (this.tail.length > 0) {
      const last = parseLine(this.tail)
      if (last !== null && wanted(last.type)) yield last
    }
    const lists: TypeRows[] = []
    for (const [type, list] of this.types) if (wanted(type)) lists.push(list)
    this.parse(lists)
    // The newest row left of any list, until none is left: the lists are each in the file's order.
    const next = lists.map((list) => list.rows.length - 1)
    for (;;) {
      let newest = -1
      let at = -1
      for (let k = 0; k < lists.length; k += 1) {
        if (next[k] >= 0 && lists[k].at[next[k]] > at) {
          newest = k
          at = lists[k].at[next[k]]
        }
      }
      if (newest === -1) return
      const row = lists[newest].rows[next[newest]]
      next[newest] -= 1
      if (row !== null) yield row
    }
  }
}
