// HOW THE ACTIVITY LOG IS READ (src/main/event-log.ts, event-index.ts).
//
// The log is read by type, and nearly all of it is rows no read asks for. It used to be parsed
// whole: every rotated file at the first read after a start, the live file at every read (on the
// owner's Mac, 2026-12-26: 166 ms for the five reads a start makes, 15 ms for each read after).
// Now a file is taken in once as where its rows are, by type, a read parses the rows of its
// types, and the live file is read on from where it stood.
//
// Two things are held here: a read answers exactly what parsing everything answered, whatever
// the log went through in between; and what a read opens, reads and parses is counted.
import { appendFileSync, existsSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, truncateSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { EventLog, type CookrewEvent, type EventQuery } from '../src/main/event-log'

/** What the code under test opened and how many bytes it read; a file whose next open is refused; and what happens just before one is opened. */
const disk = vi.hoisted(() => ({ opened: [] as string[], read: 0, refuse: '', before: null as { name: string; run: () => void } | null }))

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>()
  return {
    ...actual,
    openSync: ((...args: unknown[]) => {
      const name = String(args[0]).split(/[\\/]/).pop() ?? ''
      if (disk.before?.name === name) {
        const { run } = disk.before
        disk.before = null
        run()
      }
      if (disk.refuse === name) {
        disk.refuse = ''
        throw Object.assign(new Error(`EIO: i/o error, open '${name}'`), { code: 'EIO' })
      }
      const fd = (actual.openSync as (...a: unknown[]) => number)(...args)
      disk.opened.push(name)
      return fd
    }) as typeof actual.openSync,
    readSync: ((...args: unknown[]) => {
      const read = (actual.readSync as (...a: unknown[]) => number)(...args)
      disk.read += read
      return read
    }) as typeof actual.readSync
  }
})

const made: string[] = []
afterEach(() => {
  vi.restoreAllMocks()
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function home(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'cookrew-event-reads-'))
  made.push(dir)
  return dir
}

const TYPES = ['note.created', 'note.updated', 'browser.navigated', 'handoff.started', 'handoff.ended', 'turn.completed', 'app.exception', 'hitl.read']

/** A small deterministic generator: a failure names its seed, and is the same run again. */
function rng(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (Math.imul(state ^ (state >>> 15), 2246822507) + 0x9e3779b9) >>> 0
    state = (state ^ (state >>> 13)) >>> 0
    return state / 0x100000000
  }
}

function eventOf(n: number, random: () => number): CookrewEvent {
  const type = TYPES[Math.floor(random() * TYPES.length)]
  const entity = Math.floor(random() * 12)
  return {
    type,
    entityId: `card-${entity}`,
    entityName: random() < 0.2 ? `名字 ${entity} “quoted” \\ back` : `Card ${entity}`,
    workspaceId: `ws-${Math.floor(random() * 3)}`,
    workspaceName: 'Workspace',
    actor: random() < 0.5 ? 'agent' : 'user',
    // Mostly rising, and sometimes not: a clock that was set back, a handoff stamped when it began.
    timestamp: 1_000_000 + n * 10 - (random() < 0.1 ? Math.floor(random() * 500) : 0),
    ...(type === 'app.exception' ? { details: 'x'.repeat(Math.floor(random() * 900)) } : {}),
    ...(random() < 0.1 ? { durationMs: Math.floor(random() * 5000) } : {})
  }
}

/** Lines no EventLog writes, which a log can hold all the same. */
function oddLine(n: number, random: () => number): string {
  const event = eventOf(n, random)
  const { type, ...rest } = event
  const kinds = [
    () => JSON.stringify({ ...rest, type }), // another writer's key order
    () => ` ${JSON.stringify(event)}`, // a space in front
    () => `${JSON.stringify(event)}\r`, // a carriage return behind
    () => JSON.stringify(event).slice(0, 25), // torn
    () => '', // empty
    () => '   ', // blank
    () => 'not json at all',
    () => JSON.stringify({ type, entityId: 'no-workspace', timestamp: 5 }), // an object that is no event
    () => JSON.stringify({ type: 5, entityId: 'a', workspaceId: 'b', timestamp: 1 }),
    () => JSON.stringify([type]),
    () => 'null',
    () => JSON.stringify({ ...event, type: 'note.créée' }), // a type past ASCII
    () => JSON.stringify({ ...event, type: 'a"b\\c' }), // a type with escapes
    () => JSON.stringify({ ...event, type: '' }),
    () => `{"type":"${type}"`, // begins as a row, and is cut
    () => `{"type":"${type}",}` // begins as a row, and is no JSON
  ]
  return kinds[Math.floor(random() * kinds.length)]()
}

// ── What parsing everything answers: the rules as they were written before the index ──────────

function isEvent(value: unknown): value is CookrewEvent {
  const e = value as CookrewEvent
  return typeof e === 'object' && e !== null && typeof e.type === 'string' && typeof e.entityId === 'string' &&
    typeof e.workspaceId === 'string' && typeof e.timestamp === 'number'
}

function parseEvery(text: string): CookrewEvent[] {
  const events: CookrewEvent[] = []
  for (const line of text.split('\n')) {
    if (line.trim().length === 0) continue
    try {
      const parsed: unknown = JSON.parse(line)
      if (isEvent(parsed)) events.push(parsed)
    } catch {
      // torn
    }
  }
  return events
}

/** Every row the log holds, oldest first: the rotated files from the oldest, the live one, the lines not yet written. */
function everyRow(file: string, keepFiles: number, unwritten: readonly CookrewEvent[]): CookrewEvent[] {
  const names = [file]
  for (let n = 1; n <= keepFiles; n += 1) names.unshift(file.replace(/\.jsonl$/, `.${n}.jsonl`))
  const rows = names.flatMap((name) => {
    try {
      return parseEvery(readFileSync(name, 'utf8'))
    } catch {
      return []
    }
  })
  return [...rows, ...unwritten]
}

function matches(event: CookrewEvent, query: EventQuery): boolean {
  if (query.workspaceId !== undefined && event.workspaceId !== query.workspaceId) return false
  if (query.type !== undefined || query.types !== undefined) {
    const single = query.type !== undefined && (event.type === query.type || (query.type.endsWith('.') && event.type.startsWith(query.type)))
    const listed = query.types !== undefined && query.types.includes(event.type)
    if (!single && !listed) return false
  }
  if (query.since !== undefined && event.timestamp < query.since) return false
  if (query.until !== undefined && event.timestamp >= query.until) return false
  return true
}

function expectedQuery(all: readonly CookrewEvent[], query: EventQuery): CookrewEvent[] {
  const { limit, limitPerType } = query
  const capped = limit !== undefined && !Number.isNaN(limit) && limit !== Infinity
  const newestFirst = [...all].reverse()
  if (query.latestPerEntity === true) {
    const cap = capped ? limit : Infinity
    const newest = new Map<string, CookrewEvent>()
    for (const event of newestFirst) {
      if (!(newest.size < cap)) break
      if (!newest.has(event.entityId) && matches(event, query)) newest.set(event.entityId, event)
    }
    return [...newest.values()].reverse()
  }
  if (limitPerType !== undefined && !Number.isNaN(limitPerType) && limitPerType !== Infinity) {
    const perType = Math.floor(limitPerType)
    if (perType <= 0) return []
    const taken = new Map<string, number>()
    const each: CookrewEvent[] = []
    for (const event of newestFirst) {
      if (!matches(event, query)) continue
      const n = taken.get(event.type) ?? 0
      if (n >= perType) continue
      taken.set(event.type, n + 1)
      each.push(event)
    }
    each.reverse()
    return capped ? each.slice(Math.max(0, each.length - Math.max(0, limit))) : each
  }
  if (capped) {
    const collected: CookrewEvent[] = []
    for (const event of newestFirst) {
      if (!(collected.length < limit)) break
      if (matches(event, query)) collected.push(event)
    }
    return collected.reverse()
  }
  return all.filter((event) => matches(event, query))
}

function expectedCount(all: readonly CookrewEvent[], query: EventQuery): Record<string, number> {
  const counts: Record<string, number> = {}
  for (const event of all) if (matches(event, query)) counts[event.type] = (counts[event.type] ?? 0) + 1
  return counts
}

function someQuery(random: () => number): EventQuery {
  const pick = <T>(values: readonly T[]): T => values[Math.floor(random() * values.length)]
  const limits = [undefined, undefined, 0, 1, 3, 7, 40, 2.5, -2, NaN, Infinity, -Infinity]
  const query: EventQuery = {}
  const shape = random()
  if (shape < 0.3) query.types = [pick(TYPES), pick(TYPES), pick(TYPES)]
  else if (shape < 0.45) query.type = pick(TYPES)
  else if (shape < 0.6) query.type = pick(['note.', 'handoff.', 'app.', 'nothing.', ''])
  else if (shape < 0.7) {
    query.type = pick(['note.', pick(TYPES)])
    query.types = [pick(TYPES)]
  } else if (shape < 0.75) query.types = []
  if (random() < 0.2) query.workspaceId = pick(['ws-0', 'ws-1', 'ws-9'])
  if (random() < 0.2) query.since = 1_000_000 + Math.floor(random() * 4000)
  if (random() < 0.2) query.until = 1_000_000 + Math.floor(random() * 6000)
  const limit = pick(limits)
  if (limit !== undefined) query.limit = limit
  const mode = random()
  if (mode < 0.25) {
    const perType = pick(limits)
    if (perType !== undefined) query.limitPerType = perType
  } else if (mode < 0.45) query.latestPerEntity = true
  return query
}

describe('a read of the log answers what parsing all of it answers', () => {
  // Small files, so a run rotates many times: 3 kept, the oldest dropped.
  const options = { maxBytes: 6_000, keepFiles: 3, flushMs: 3_600_000 }

  for (const seed of [1, 2, 3, 4, 5, 6, 7, 8]) {
    it(`through appends, rotations, another writer and lines no log writes (seed ${seed})`, () => {
      const random = rng(seed)
      const file = path.join(home(), 'events.jsonl')
      const log = new EventLog(file, options)
      const other = new EventLog(file, options) // another process on the same log
      let unwritten: CookrewEvent[] = []
      let n = 0
      // What the run went through, so a run that compared nothing with nothing does not pass.
      const seen = { reads: 0, rows: 0, cut: 0, files: new Set<number>() }
      const check = (who: EventLog, pending: readonly CookrewEvent[], label: string): void => {
        const all = everyRow(file, options.keepFiles, pending)
        if (existsSync(file)) seen.files.add(statSync(file).ino)
        for (let q = 0; q < 6; q += 1) {
          const query = someQuery(random)
          const told = `${label}, seed ${seed}, row ${n}: ${JSON.stringify(query)}`
          const want = expectedQuery(all, query)
          expect(who.query(query), told).toEqual(want)
          if (q === 0) {
            const counts = who.count(query)
            expect(counts, `count ${told}`).toEqual(expectedCount(all, query))
            // In the order each type first comes in the log, as an answer on the wire lists them.
            expect(Object.keys(counts), `count order ${told}`).toEqual(Object.keys(expectedCount(all, query)))
          }
          seen.reads += 1
          seen.rows += want.length
          if (want.length > 0 && want.length < all.filter((event) => matches(event, query)).length) seen.cut += 1
        }
      }
      for (let step = 0; step < 220; step += 1) {
        const act = random()
        if (act < 0.55) {
          const event = eventOf((n += 1), random)
          log.append(event)
          unwritten = [...unwritten, event]
        } else if (act < 0.7) {
          log.flush()
          unwritten = []
        } else if (act < 0.8) {
          // The other writer's rows land in the file at once.
          for (let k = 0; k < 1 + Math.floor(random() * 4); k += 1) other.append(eventOf((n += 1), random))
          other.flush()
        } else if (act < 0.9) {
          appendFileSync(file, `${oddLine((n += 1), random)}\n`)
        } else if (act < 0.94) {
          // A write another process is in the middle of: a row with no end of line yet.
          const whole = JSON.stringify(eventOf((n += 1), random))
          const cut = random() < 0.5 ? whole.length : Math.floor(random() * whole.length)
          appendFileSync(file, whole.slice(0, cut))
          check(log, unwritten, 'mid-write')
          appendFileSync(file, `${whole.slice(cut)}\n`)
        }
        if (random() < 0.35) check(log, unwritten, 'the same log')
        if (random() < 0.05) check(new EventLog(file, options), [], 'a log just started')
      }
      log.flush()
      check(log, [], 'at the end')
      check(new EventLog(file, options), [], 'a log started at the end')
      expect(readdirSync(path.dirname(file)).length).toBe(options.keepFiles + 1)
      // Hundreds of reads, most of them of rows, many cut by a limit, across several live files.
      expect(seen.reads).toBeGreaterThan(300)
      expect(seen.rows).toBeGreaterThan(2_000)
      expect(seen.cut).toBeGreaterThan(30)
      expect(seen.files.size).toBeGreaterThan(3)
    })
  }

  it('gives a row the keys its line had, and one copy of a row to every read', () => {
    const file = path.join(home(), 'events.jsonl')
    const log = new EventLog(file, options)
    const plain: CookrewEvent = { type: 'note.created', entityId: 'a', entityName: 'A', workspaceId: 'w', workspaceName: 'W', actor: 'agent', timestamp: 1 }
    log.append(plain)
    log.append({ ...plain, timestamp: 2, details: 'd', durationMs: 5 })
    log.flush()
    const [first, second] = log.query({ type: 'note.created' })
    expect(Object.keys(first)).toEqual(Object.keys(plain))
    expect(Object.keys(second)).toEqual([...Object.keys(plain), 'details', 'durationMs'])
    expect(log.query({ types: ['note.created'], limit: 1 })[0]).toBe(second)
  })

  it('does not give a line that names its type twice', () => {
    const file = path.join(home(), 'events.jsonl')
    const row = { entityId: 'a', entityName: 'A', workspaceId: 'w', workspaceName: 'W', actor: 'agent', timestamp: 1 }
    writeFileSync(file, `{"type":"note.created","type":"note.updated",${JSON.stringify(row).slice(1)}\n${JSON.stringify({ type: 'note.created', ...row })}\n`)
    const log = new EventLog(file, options)
    expect(log.query({}).map((e) => e.type)).toEqual(['note.created'])
    expect(log.query({ type: 'note.updated' })).toEqual([])
  })
})

describe('what a read costs', () => {
  const options = { maxBytes: 40_000, keepFiles: 3, flushMs: 3_600_000 }
  const row = (type: string, n: number, extra: Partial<CookrewEvent> = {}): CookrewEvent => ({
    type, entityId: `card-${n % 9}`, entityName: 'Card', workspaceId: 'w', workspaceName: 'W', actor: 'agent', timestamp: n, ...extra
  })

  /** A log of four full files: mostly long rows of one type, a few short ones of two others. */
  function filled(): { file: string; rows: number } {
    const file = path.join(home(), 'events.jsonl')
    const log = new EventLog(file, options)
    let n = 0
    while (readdirSync(path.dirname(file)).length < options.keepFiles + 1) {
      for (let k = 0; k < 40; k += 1) {
        n += 1
        log.append(n % 10 === 0 ? row('handoff.started', n) : n % 10 === 5 ? row('note.updated', n) : row('app.exception', n, { details: 'x'.repeat(400) }))
      }
      log.flush()
    }
    return { file, rows: n }
  }

  const counted = <T>(run: () => T): { answer: T; opened: string[]; read: number } => {
    disk.opened = []
    disk.read = 0
    const answer = run()
    return { answer, opened: [...disk.opened].sort(), read: disk.read }
  }
  const names = (file: string): string[] => readdirSync(path.dirname(file)).sort()
  const sizeOf = (file: string): number => names(file).reduce((sum, name) => sum + statSync(path.join(path.dirname(file), name)).size, 0)

  it('opens every file once at the first read, and none at the next', () => {
    const { file } = filled()
    const log = new EventLog(file, options)
    const first = counted(() => log.query({ type: 'handoff.started' }))
    expect(first.opened).toEqual(names(file))
    expect(first.read).toBe(sizeOf(file))
    const second = counted(() => log.query({ type: 'handoff.started' }))
    expect(second.opened).toEqual([])
    expect(second.answer).toEqual(first.answer)
    expect(counted(() => log.count({ type: 'handoff.' })).opened).toEqual([])
  })

  it('parses the rows of the types asked for, and no other', () => {
    const { file, rows } = filled()
    const log = new EventLog(file, options)
    const parse = vi.spyOn(JSON, 'parse')
    const handoffs = log.query({ type: 'handoff.started' })
    expect(handoffs.length).toBeGreaterThan(20)
    expect(parse.mock.calls.length).toBe(handoffs.length)
    // Asked again: nothing is parsed. Another type: its rows, once.
    parse.mockClear()
    log.query({ types: ['handoff.started'], limitPerType: 5 })
    expect(parse.mock.calls.length).toBe(0)
    const notes = log.query({ type: 'note.updated' })
    expect(parse.mock.calls.length).toBe(notes.length)
    expect(handoffs.length + notes.length).toBeLessThan(rows / 4)
  })

  it('reads of the live file what it gained', () => {
    const { file } = filled()
    const log = new EventLog(file, options)
    log.query({ type: 'handoff.started' })
    const before = statSync(file).size
    const writer = new EventLog(file, options)
    writer.append(row('handoff.started', 900_001))
    writer.append(row('app.exception', 900_002, { details: 'y'.repeat(300) }))
    writer.flush()
    const gained = statSync(file).size - before
    const parse = vi.spyOn(JSON, 'parse')
    const next = counted(() => log.query({ type: 'handoff.started' }))
    expect(next.opened).toEqual(['events.jsonl'])
    // What it gained, and the first bytes that say it is the file it was.
    expect(next.read).toBeLessThanOrEqual(gained + 64)
    expect(next.answer.at(-1)?.timestamp).toBe(900_001)
    // The new row of the type already asked for, and not the one of the other.
    expect(parse.mock.calls.length).toBe(1)
  })

  it('follows a rotation without reading the renamed files again', () => {
    const { file } = filled()
    const log = new EventLog(file, options)
    const before = log.query({ type: 'handoff.started' })
    const oldest = readFileSync(file.replace(/\.jsonl$/, '.3.jsonl'), 'utf8').split('\n').filter((line) => line.includes('"handoff.started"')).length
    // Rotate by hand, as a flush past the cap does: 3 is dropped, each file takes the next name, a new live file begins.
    for (const [from, to] of [[2, 3], [1, 2]]) renameSync(file.replace(/\.jsonl$/, `.${from}.jsonl`), file.replace(/\.jsonl$/, `.${to}.jsonl`))
    renameSync(file, file.replace(/\.jsonl$/, '.1.jsonl'))
    writeFileSync(file, `${JSON.stringify(row('handoff.started', 950_000))}\n`)
    const after = counted(() => log.query({ type: 'handoff.started' }))
    expect(after.opened).toEqual(['events.jsonl'])
    expect(after.answer.length).toBe(before.length - oldest + 1)
    expect(after.answer.at(-1)?.timestamp).toBe(950_000)
  })

  it('does not take another file for the one it holds when the names move under a read', () => {
    const { file } = filled()
    const log = new EventLog(file, options)
    log.query({ type: 'handoff.started' })
    const named = (n: number): string => file.replace(/\.jsonl$/, `.${n}.jsonl`)
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    // Another process rotates between this read's look at the names and its read of the second file's rows.
    disk.before = {
      name: 'events.2.jsonl',
      run: () => {
        renameSync(named(2), named(3))
        renameSync(named(1), named(2))
        renameSync(file, named(1))
        writeFileSync(file, `${JSON.stringify(row('note.updated', 990_000))}\n`)
      }
    }
    const during = log.query({ type: 'note.updated' })
    expect(disk.before).toBeNull()
    expect(error).toHaveBeenCalled()
    const whole = new EventLog(file, options).query({ type: 'note.updated' })
    expect(during.length).toBeLessThan(whole.length)
    expect(log.query({ type: 'note.updated' })).toEqual(whole)
    expect(whole.at(-1)?.timestamp).toBe(990_000)
  })

  it('does not take the rows of a file cut short under a read for rows that are gone', () => {
    const { file } = filled()
    const log = new EventLog(file, options)
    log.query({ type: 'handoff.started' })
    const second = file.replace(/\.jsonl$/, '.2.jsonl')
    const whole = new EventLog(file, options).query({ type: 'note.updated' })
    const words = readFileSync(second)
    const stat = statSync(second)
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    // Cut between this read's look at the file and its read of the rows.
    disk.before = { name: 'events.2.jsonl', run: () => truncateSync(second, 100) }
    expect(log.query({ type: 'note.updated' }).length).toBeLessThan(whole.length)
    expect(error).toHaveBeenCalled()
    // The file as it was again: its rows are read then, not remembered as none.
    writeFileSync(second, words)
    utimesSync(second, stat.atime, stat.mtime)
    expect(statSync(second).ino).toBe(stat.ino)
    expect(log.query({ type: 'note.updated' })).toEqual(whole)
  })

  it('reads again a file that is another one under the name', () => {
    const { file } = filled()
    const log = new EventLog(file, options)
    log.query({ type: 'handoff.started' })
    const live = statSync(file)
    // Written over in place and longer: the same inode, another beginning.
    const late = 2_000_000
    writeFileSync(file, `${[1, 2, 3].map((n) => JSON.stringify(row('note.updated', late + n))).join('\n')}\n${'#'.repeat(live.size)}\n`)
    expect(log.query({ type: 'note.updated', since: late }).map((e) => e.timestamp - late)).toEqual([1, 2, 3])
    // As long as it was, written at another time.
    const one = `${JSON.stringify(row('note.updated', late + 71))}\n`
    const other = `${JSON.stringify(row('note.updated', late + 72))}\n`
    writeFileSync(file, one)
    expect(log.query({ type: 'note.updated', since: late }).map((e) => e.timestamp - late)).toEqual([71])
    const stat = statSync(file)
    writeFileSync(file, other)
    utimesSync(file, stat.atime, new Date(stat.mtimeMs + 5_000))
    expect(statSync(file).size).toBe(stat.size)
    expect(log.query({ type: 'note.updated', since: late }).map((e) => e.timestamp - late)).toEqual([72])
  })

  it('answers with what it has when a file cannot be read, and rightly at the next read', () => {
    const { file } = filled()
    const log = new EventLog(file, options)
    log.query({ type: 'handoff.started' })
    const whole = new EventLog(file, options).query({ type: 'note.updated' })
    const inSecond = readFileSync(file.replace(/\.jsonl$/, '.2.jsonl'), 'utf8').split('\n').filter((line) => line.includes('"note.updated"')).length
    expect(inSecond).toBeGreaterThan(0)
    // The rows of a type not parsed yet are read from the file again: that read fails, once.
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    disk.refuse = 'events.2.jsonl'
    const without = log.query({ type: 'note.updated' })
    expect(error).toHaveBeenCalledTimes(1)
    expect(without.length).toBe(whole.length - inSecond)
    expect(log.query({ type: 'note.updated' })).toEqual(whole)
    // A file that cannot be opened at all is left out, and is there again when it can.
    const fresh = new EventLog(file, options)
    disk.refuse = 'events.1.jsonl'
    const inFirst = readFileSync(file.replace(/\.jsonl$/, '.1.jsonl'), 'utf8').split('\n').filter((line) => line.includes('"note.updated"')).length
    expect(fresh.query({ type: 'note.updated' }).length).toBe(whole.length - inFirst)
    expect(fresh.query({ type: 'note.updated' })).toEqual(whole)
  })
})
