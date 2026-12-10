import fs, { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CookrewEvent, EventLog } from '../src/main/event-log'

function event(overrides: Partial<CookrewEvent> = {}): CookrewEvent {
  return {
    type: 'terminal.created',
    entityId: 't1',
    entityName: 'Coder',
    workspaceId: 'ws-a',
    workspaceName: 'Alpha',
    actor: 'user',
    timestamp: 1000,
    ...overrides
  }
}

function makeLog(options = {}): { log: EventLog; file: string } {
  const file = path.join(mkdtempSync(path.join(tmpdir(), 'cookrew-events-')), 'events.jsonl')
  return { log: new EventLog(file, { flushMs: 5, ...options }), file }
}

/**
 * The .jsonl files `run` read, by base name, in order. event-log.ts imports
 * named bindings from node:fs, so the counter goes on the default export and
 * the ESM bindings are re-synced — the technique tests/perf/latency.perf.ts
 * uses for the same question.
 */
function jsonlReadsDuring(run: () => void): string[] {
  const real = fs.readFileSync
  const seen: string[] = []
  fs.readFileSync = function counted(this: unknown, file: Parameters<typeof fs.readFileSync>[0], ...rest: unknown[]) {
    if (typeof file === 'string' && file.endsWith('.jsonl')) seen.push(path.basename(file))
    return (real as (...a: unknown[]) => Buffer | string).call(this, file, ...rest)
  } as typeof fs.readFileSync
  syncBuiltinESMExports()
  try {
    run()
  } finally {
    fs.readFileSync = real
    syncBuiltinESMExports()
  }
  return seen
}

const rotatedOf = (file: string, n: number): string => file.replace('.jsonl', `.${n}.jsonl`)

describe('EventLog', () => {
  afterEach(() => vi.useRealTimers())

  it('buffers appends, emits live, and flushes as JSONL', () => {
    const { log, file } = makeLog()
    const seen: CookrewEvent[] = []
    log.on('event', (e: CookrewEvent) => seen.push(e))

    log.append(event())
    log.append(event({ type: 'note.created', entityId: 'n1' }))
    expect(seen).toHaveLength(2) // live stream fires before the write
    expect(existsSync(file)).toBe(false) // not yet flushed (buffered)

    log.flush()
    const lines = readFileSync(file, 'utf8').trim().split('\n')
    expect(lines).toHaveLength(2)
    expect(JSON.parse(lines[1]).type).toBe('note.created')
  })

  it('keeps a burst off the caller hot path and coalesces it behind one timer', () => {
    vi.useFakeTimers()
    const { log, file } = makeLog({ flushMs: 200 })
    const seen: CookrewEvent[] = []
    log.on('event', (e: CookrewEvent) => seen.push(e))

    for (let i = 0; i < 30; i += 1) log.append(event({ entityId: `t${i}` }))

    expect(seen).toHaveLength(30)
    expect(existsSync(file)).toBe(false)
    expect(vi.getTimerCount()).toBe(1)

    vi.advanceTimersByTime(199)
    expect(existsSync(file)).toBe(false)
    vi.advanceTimersByTime(1)
    expect(readFileSync(file, 'utf8').trim().split('\n')).toHaveLength(30)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('queries buffered + persisted events with filters', () => {
    const { log } = makeLog()
    log.append(event({ timestamp: 100 }))
    log.flush()
    log.append(event({ type: 'terminal.dismissed', workspaceId: 'ws-b', timestamp: 200 }))
    log.append(event({ type: 'workspace.switched', timestamp: 300 }))

    expect(log.query()).toHaveLength(3)
    expect(log.query({ workspaceId: 'ws-b' })).toHaveLength(1)
    expect(log.query({ type: 'terminal.' })).toHaveLength(2) // prefix filter
    expect(log.query({ type: 'workspace.switched' })).toHaveLength(1)
    expect(log.query({ since: 150, until: 250 })[0].type).toBe('terminal.dismissed')
    expect(log.query({ limit: 1 })[0].type).toBe('workspace.switched') // newest kept
  })

  // limitPerType: the newest N of EACH type, so one busy type cannot crowd
  // another out of a read of several (the HITL bar's boot, hitl-artifacts.ts).
  it('keeps the newest N of each type apart: a flood of one type evicts no other', () => {
    const { log } = makeLog()
    log.append(event({ type: 'browser.navigated', entityId: 'old-page', timestamp: 10 }))
    for (let i = 0; i < 50; i += 1) log.append(event({ type: 'note.updated', entityId: `n${i}`, timestamp: 100 + i }))
    log.append(event({ type: 'browser.navigated', entityId: 'new-page', timestamp: 500 }))
    log.append(event({ type: 'terminal.created', entityId: 'unlisted', timestamp: 600 }))
    log.flush()
    const rows = log.query({ types: ['note.updated', 'browser.navigated'], limitPerType: 3 })
    // Oldest first, as every query answers; three notes, and BOTH browser rows.
    expect(rows.map((e) => e.entityId)).toEqual(['old-page', 'n47', 'n48', 'n49', 'new-page'])
  })

  // THE EQUIVALENCE the HITL boot read rests on (hitl-artifacts.ts): one read
  // with limitPerType N returns exactly the rows of one `limit: N` read per
  // type, and so the same oldest row. Random logs, rotated across files.
  it('equals one limit read per type, row for row, on random logs across rotated files', () => {
    const types = ['note.created', 'note.updated', 'browser.created', 'browser.navigated']
    let seed = 7
    const random = (): number => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648
    for (let round = 0; round < 8; round += 1) {
      const { log } = makeLog({ maxBytes: 4 * 1024, keepFiles: 6 })
      const total = 40 + Math.floor(random() * 160)
      for (let i = 0; i < total; i += 1) {
        // Skewed: one type floods, as an agent rewriting notes does.
        const type = random() < 0.7 ? 'note.updated' : types[Math.floor(random() * types.length)]
        log.append(event({ type, entityId: `e${round}-${i}`, timestamp: 1000 + i, workspaceId: random() < 0.5 ? 'ws-a' : 'ws-b' }))
        if (i % 25 === 0) log.flush()
      }
      log.flush()
      for (const perType of [1, 3, 10]) {
        for (const filter of [{}, { workspaceId: 'ws-a' }, { since: 1000 + Math.floor(total / 3) }]) {
          const joint = log.query({ ...filter, types, limitPerType: perType })
          const apart = types.flatMap((type) => log.query({ ...filter, type, limit: perType }))
          expect(new Set(joint.map((e) => e.entityId))).toEqual(new Set(apart.map((e) => e.entityId)))
          expect(joint).toHaveLength(apart.length)
          const oldest = (rows: CookrewEvent[]): number => Math.min(...rows.map((e) => e.timestamp))
          if (apart.length > 0) expect(oldest(joint)).toBe(oldest(apart))
        }
      }
    }
  })

  it('a per-type limit of zero or less reads nothing, and a fraction rounds down, as limit does', () => {
    const { log } = makeLog()
    for (let i = 0; i < 4; i += 1) log.append(event({ type: 'note.created', entityId: `c${i}`, timestamp: 10 + i }))
    log.flush()
    for (const none of [0, -2, -Infinity]) expect(log.query({ types: ['note.created'], limitPerType: none })).toEqual([])
    expect(log.query({ types: ['note.created'], limitPerType: 2.7 }).map((e) => e.entityId)).toEqual(['c2', 'c3'])
    expect(log.query({ types: ['note.created'], limitPerType: Number.NaN })).toHaveLength(4)
  })

  it('applies limitPerType before limit, and with the other filters', () => {
    const { log } = makeLog()
    for (let i = 0; i < 5; i += 1) {
      log.append(event({ type: 'note.created', entityId: `c${i}`, timestamp: 10 + i }))
      log.append(event({ type: 'note.deleted', entityId: `d${i}`, timestamp: 20 + i, workspaceId: i % 2 === 0 ? 'ws-a' : 'ws-b' }))
    }
    log.flush()
    // Two of each (c3 d3 c4 d4, in the log's order), then the newest three of those.
    expect(log.query({ types: ['note.created', 'note.deleted'], limitPerType: 2, limit: 3 }).map((e) => e.entityId)).toEqual(['d3', 'c4', 'd4'])
    expect(log.query({ types: ['note.deleted'], limitPerType: 2, workspaceId: 'ws-a' }).map((e) => e.entityId)).toEqual(['d2', 'd4'])
    expect(log.query({ types: ['note.created'], limitPerType: 2, since: 14 }).map((e) => e.entityId)).toEqual(['c4'])
  })

  it('counts by type for metrics', () => {
    const { log } = makeLog()
    log.append(event())
    log.append(event())
    log.append(event({ type: 'connection.made' }))
    expect(log.count()).toEqual({ 'terminal.created': 2, 'connection.made': 1 })
    expect(log.count({ type: 'terminal.' })).toEqual({ 'terminal.created': 2 })
  })

  it('rotates past the size cap keeping N files, and query spans them', () => {
    const { log, file } = makeLog({ maxBytes: 200, keepFiles: 2 })
    for (let i = 0; i < 8; i += 1) {
      log.append(event({ entityId: `t${i}`, timestamp: i }))
      log.flush() // each flush checks size, forcing rolls
    }
    expect(existsSync(file.replace('.jsonl', '.1.jsonl'))).toBe(true)
    // Rotation happened, nothing crashed, and recent events remain queryable.
    const all = log.query()
    expect(all.length).toBeGreaterThan(2)
    expect(all[all.length - 1].entityId).toBe('t7')
  })

  it('skips corrupt lines instead of failing the query', () => {
    const { log, file } = makeLog()
    log.append(event())
    log.flush()
    writeFileSync(file, readFileSync(file, 'utf8') + '{torn line\n', 'utf8')
    log.append(event({ type: 'note.created' }))
    expect(log.query()).toHaveLength(2)
  })

  describe('rotated files are parsed once', () => {
    const opts = { maxBytes: 600, keepFiles: 3 }

    /** Enough same-shaped events, flushed in fours, to fill every rotated slot. */
    function fillRotated(log: EventLog, count: number): void {
      for (let i = 0; i < count; i += 1) {
        log.append(
          event({ type: i % 3 === 0 ? 'turn.completed' : 'terminal.created', entityId: `t${i}`, timestamp: i })
        )
        if (i % 4 === 3) log.flush()
      }
    }

    it('a limited query on a rotated log keeps exactly the rows filter-then-slice kept', () => {
      const { log, file } = makeLog(opts)
      fillRotated(log, 60)
      log.append(event({ type: 'turn.completed', entityId: 't60', timestamp: 60 })) // stays buffered
      log.append(event({ entityId: 't61', timestamp: 61 }))
      expect(existsSync(rotatedOf(file, 3))).toBe(true)

      const liveFirst = JSON.parse(readFileSync(file, 'utf8').split('\n')[0]) as CookrewEvent
      const queries = [
        { type: 'turn.completed' },
        { type: 'terminal.' },
        { types: ['turn.completed', 'terminal.created'] },
        { workspaceId: 'ws-a', since: 10, until: 50 },
        {}
      ]
      // The old code, verbatim: filter everything, then keep the tail.
      const oldTail = (rows: CookrewEvent[], limit: number): CookrewEvent[] =>
        rows.length > limit ? rows.slice(rows.length - limit) : rows
      for (const base of queries) {
        const reference = log.query(base)
        for (const limit of [1, 5, 13, 40, 1000, 0, -1, -0.5, 2.5, NaN, Infinity, -Infinity]) {
          expect(log.query({ ...base, limit }), JSON.stringify({ ...base, limit })).toEqual(oldTail(reference, limit))
        }
      }
      // The limited answer really spans the rotated files: keep two more rows
      // than events.jsonl and the buffer hold, and the oldest row predates
      // everything in events.jsonl while the newest is the buffered one.
      const timed = log.query({ type: 'turn.completed' })
      const recent = timed.filter((r) => r.timestamp >= liveFirst.timestamp).length
      const spanning = log.query({ type: 'turn.completed', limit: recent + 2 })
      expect(spanning).toHaveLength(recent + 2)
      expect(spanning[0].timestamp).toBeLessThan(liveFirst.timestamp)
      expect(spanning[recent + 1].entityId).toBe('t60')
    })

    it('reads only events.jsonl once the rotated files are cached, and follows a rotation', () => {
      const { log, file } = makeLog(opts)
      fillRotated(log, 40)
      expect(existsSync(rotatedOf(file, 3))).toBe(true)

      const cold = jsonlReadsDuring(() => log.query())
      expect(cold).toEqual(['events.3.jsonl', 'events.2.jsonl', 'events.1.jsonl', 'events.jsonl'])
      const warm = jsonlReadsDuring(() => log.query({ type: 'turn.completed', limit: 3 }))
      expect(warm).toEqual(['events.jsonl'])

      const before = log.query()
      const oldestBefore = before[0].entityId
      fillRotated(log, 60) // t40..t59 land, and the live file rolls at least once
      const after = log.query()
      // The rows are what a cache-less reader sees: the newest appended is
      // there, the oldest rotated file has been dropped, nothing stale.
      expect(after).toEqual(new EventLog(file, opts).query())
      expect(after[after.length - 1].entityId).toBe('t59')
      expect(after[0].entityId).not.toBe(oldestBefore)
      // Only the file that just left events.jsonl was parsed; the arrays that
      // moved from events.1 to events.2 and events.2 to events.3 came from
      // the cache.
      const reads = jsonlReadsDuring(() => log.query())
      expect(reads).toEqual(['events.jsonl'])
      // Query, then rotate exactly once, then query: one rotated read.
      const flushesUntilRoll = (): void => {
        const wasAt = fs.statSync(rotatedOf(file, 1)).ino
        let i = 100
        while (fs.statSync(rotatedOf(file, 1)).ino === wasAt) {
          if (i > 200) throw new Error('the live file never rotated')
          log.append(event({ entityId: `t${i}`, timestamp: i }))
          log.flush()
          i += 1
        }
      }
      flushesUntilRoll()
      expect(jsonlReadsDuring(() => log.query())).toEqual(['events.1.jsonl', 'events.jsonl'])
      expect(jsonlReadsDuring(() => log.query())).toEqual(['events.jsonl'])
    })

    it('serves a rotated row with exactly the keys its line had, like the live file does', () => {
      const { log, file } = makeLog(opts)
      // The minimum isEvent accepts: no entityName, workspaceName, actor.
      const bare = { type: 'note.created', entityId: 'bare', workspaceId: 'ws-a', timestamp: 1 }
      fs.writeFileSync(rotatedOf(file, 1), JSON.stringify(bare) + '\n', 'utf8')
      fs.writeFileSync(file, JSON.stringify(bare) + '\n', 'utf8')
      log.query() // warms the cache: the rotated row now comes from shared strings
      const [fromRotated, fromLive] = log.query({ type: 'note.created' })
      expect(Object.keys(fromRotated)).toEqual(Object.keys(bare))
      expect(fromRotated).toStrictEqual(fromLive)
      expect(fromRotated).toStrictEqual(bare)
    })

    it('rejects a file name it cannot rotate', () => {
      expect(() => new EventLog('/tmp/cookrew-events-no-suffix')).toThrow(/\.jsonl/)
    })

    it('does not pin a rotated file that changed between the stat and the read, and re-reads it next time', () => {
      const { log, file } = makeLog(opts)
      fillRotated(log, 40)
      const target = rotatedOf(file, 2)
      const swapped = event({ type: 'note.created', entityId: 'swapped-in', timestamp: 7 })
      // The read sees a different file than the stat did: the swap happens
      // inside readFileSync, after loadRotated has taken the identity.
      const real = fs.readFileSync
      fs.readFileSync = function swapping(this: unknown, p: Parameters<typeof fs.readFileSync>[0], ...rest: unknown[]) {
        if (p === target) {
          fs.readFileSync = real
          syncBuiltinESMExports()
          real.call(null, p, 'utf8') // the read that the stat described
          fs.writeFileSync(target, JSON.stringify(swapped) + '\n', 'utf8')
        }
        return (real as (...a: unknown[]) => Buffer | string).call(this, p, ...rest)
      } as typeof fs.readFileSync
      syncBuiltinESMExports()
      const seenAtSwap = log.query({ type: 'note.created' })
      expect(seenAtSwap.map((r) => r.entityId)).toEqual(['swapped-in']) // served what was read
      // Not pinned: the next query reads events.2.jsonl again, and a
      // same-size rewrite (new mtime) is picked up as well.
      expect(jsonlReadsDuring(() => log.query())).toEqual(['events.2.jsonl', 'events.jsonl'])
      expect(jsonlReadsDuring(() => log.query())).toEqual(['events.jsonl'])
      const rewritten = event({ type: 'note.created', entityId: 'rewrite-in', timestamp: 7 })
      expect(JSON.stringify(rewritten).length).toBe(JSON.stringify(swapped).length)
      fs.writeFileSync(target, JSON.stringify(rewritten) + '\n', 'utf8')
      // The premise is a NEW mtime. Two writes this close can share one clock
      // tick (Windows' file times are that coarse), so the move is made explicit.
      const later = new Date(fs.statSync(target).mtimeMs + 2000)
      fs.utimesSync(target, later, later)
      expect(log.query({ type: 'note.created' }).map((r) => r.entityId)).toEqual(['rewrite-in'])
    })

    it('re-reads a rotated file whose size changed underneath the cache', () => {
      const { log, file } = makeLog(opts)
      fillRotated(log, 40)
      log.query()
      const extra = event({ type: 'note.created', entityId: 'injected', timestamp: 7 })
      fs.appendFileSync(rotatedOf(file, 2), JSON.stringify(extra) + '\n', 'utf8')
      const rows = log.query({ type: 'note.created' })
      expect(rows.map((r) => r.entityId)).toEqual(['injected'])
      expect(jsonlReadsDuring(() => log.query())).toEqual(['events.jsonl'])
    })
  })
})

describe('a grouped toast reads as English', () => {
  it('pluralises the noun and never repeats it in the verb', async () => {
    const { groupedLine } = await import('../src/renderer/src/event-log')
    expect(groupedLine('dispatch.interrupted', 2)).toBe('2 dispatches interrupted')
    expect(groupedLine('dispatch.done', 3)).toBe('3 dispatches finished')
    expect(groupedLine('terminal.killed', 2)).toBe('2 agents retired')
    expect(groupedLine('browser.created', 4)).toBe('4 browsers created')
  })
})
