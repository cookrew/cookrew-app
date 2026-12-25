// THE BLOCK CACHE COUNTS WHAT IT HOLDS, NOT THE FILES IT READ (trace-memo.ts).
//
// A cached transcript is its parsed blocks: a small part of the file. The
// budget counted the file's bytes, so one large transcript filled it alone,
// was let go 15 s after its last ask, and was read whole again at the next.
// These tests hold the three parts of the change: a cut preview does not keep
// the text it was cut from, the count of what an entry holds follows what its
// blocks hold, and a file that is large on disk and small in blocks stays.

import { appendFileSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import v8 from 'node:v8'
import vm from 'node:vm'
import { describe, expect, it } from 'vitest'
import { WorkspaceStore } from '../src/main/store'
import { TraceReader } from '../src/main/trace'
import { heldAfter, heldBytes, WholeReads } from '../src/main/trace-memo'
import { createClaudeTraceAccumulator, traceResultHead } from '../src/shared/trace-blocks'

const T0 = Date.parse('2026-12-25T10:00:00.000Z')
const iso = (ms: number): string => new Date(ms).toISOString()
const user = (uuid: string, text: string, ms: number): string =>
  JSON.stringify({ type: 'user', uuid, timestamp: iso(ms), message: { role: 'user', content: text } })
const toolUse = (uuid: string, id: string, ms: number, command = `run ${id}`): string =>
  JSON.stringify({
    type: 'assistant',
    uuid,
    timestamp: iso(ms),
    message: { role: 'assistant', content: [{ type: 'tool_use', id, name: 'Bash', input: { command } }], stop_reason: 'tool_use' }
  })
const toolResult = (id: string, ms: number, content: string): string =>
  JSON.stringify({ type: 'user', timestamp: iso(ms), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content }] } })
const reply = (uuid: string, text: string, ms: number): string =>
  JSON.stringify({ type: 'assistant', uuid, timestamp: iso(ms), message: { role: 'assistant', content: [{ type: 'text', text }], stop_reason: 'end_turn' } })

/** One prompt, `calls` tool calls whose results are `resultChars` long each, one reply. */
function exchange(name: string, calls: number, resultChars: number, at: number): string[] {
  const lines = [user(`${name}-u`, `prompt ${name}`, at)]
  for (let i = 0; i < calls; i += 1) {
    lines.push(toolUse(`${name}-a${i}`, `${name}-t${i}`, at + 2 * i + 1))
    // Each result differs from the first character on: nothing is shared between two.
    lines.push(toolResult(`${name}-t${i}`, at + 2 * i + 2, `${name}-${i} ${'r'.repeat(resultChars)}`))
  }
  lines.push(reply(`${name}-r`, `done ${name}`, at + 2 * calls + 1))
  return lines
}

const write = (file: string, lines: readonly string[]): void => writeFileSync(file, lines.map((line) => `${line}\n`).join(''))

function reader(blockMemo: { maxBytes?: number; maxCount?: number; keepNewest?: number; minResidencyMs?: number }): { reader: TraceReader; dir: string } {
  const dir = mkdtempSync(path.join(tmpdir(), 'trace-held-'))
  return { reader: new TraceReader(new WorkspaceStore(mkdtempSync(path.join(tmpdir(), 'trace-held-store-'))), { projectsDir: dir, blockMemo }), dir }
}

/** The heap in use after a full collection. */
function heapAfterGc(): number {
  v8.setFlagsFromString('--expose-gc')
  const gc = vm.runInNewContext('gc') as () => void
  gc()
  gc()
  return process.memoryUsage().heapUsed
}

describe('a cut preview', () => {
  it('is what the slice with its ellipsis was, to the code unit', () => {
    // A cut that falls inside a surrogate pair leaves half of it, as it always did.
    const texts = [
      'short',
      'x'.repeat(160),
      'x'.repeat(161),
      `${'é'.repeat(200)}`,
      `${'汉'.repeat(300)}`,
      `${'a'.repeat(158)}😀${'b'.repeat(40)}`,
      `${'😀'.repeat(100)}`,
      `${'a'.repeat(159)}\ud83d`,
      `line one\nline two\t${'z'.repeat(400)}`
    ]
    for (const text of texts) {
      const expected = text.length > 160 ? `${text.slice(0, 159)}…` : text
      const got = traceResultHead(text)
      expect(got.length).toBe(expected.length)
      expect(got === expected, `a text of ${text.length}`).toBe(true)
    }
  })

  it('does not keep the text it was cut from', () => {
    // 64 results of 256 KB each: 16 MB of text, of which the blocks show 160 characters each.
    const before = heapAfterGc()
    let lines = exchange('big', 64, 256 * 1024, T0)
    const parser = createClaudeTraceAccumulator()
    parser.feed(lines)
    const blocks = parser.blocks()
    lines = []
    const held = heapAfterGc() - before
    expect(blocks[0].activity.length).toBe(64)
    // Kept by their previews, the results alone were 16 MB (32 as two-byte text).
    expect(held).toBeLessThan(4 * 1024 * 1024)
  })
})

describe('heldBytes', () => {
  it('counts two bytes a character, and a flat cost for every string and object', () => {
    expect(heldBytes('')).toBe(24)
    expect(heldBytes('abcd')).toBe(24 + 8)
    expect(heldBytes(7)).toBe(0)
    expect(heldBytes(true)).toBe(0)
    expect(heldBytes(null)).toBe(0)
    expect(heldBytes(undefined)).toBe(0)
    expect(heldBytes({})).toBe(32)
    expect(heldBytes([])).toBe(32)
    expect(heldBytes({ a: 1, b: 'xy' })).toBe(32 + 8 + 8 + 24 + 4)
    expect(heldBytes(['xy', { c: 'z' }])).toBe(32 + (8 + 24 + 4) + (8 + 32 + 8 + 24 + 2))
  })

  it('follows what the blocks of a transcript hold', () => {
    const small = createClaudeTraceAccumulator()
    small.feed(exchange('s', 4, 100, T0))
    const large = createClaudeTraceAccumulator()
    large.feed([...exchange('l', 4, 100, T0), user('l-u2', 'p'.repeat(50_000), T0 + 100), reply('l-r2', 'q'.repeat(30_000), T0 + 101)])
    const gained = heldBytes(large.blocks()) - heldBytes(small.blocks())
    // 80 000 characters more, at two bytes each, and a block's worth of objects.
    expect(gained).toBeGreaterThan(160_000)
    expect(gained).toBeLessThan(165_000)
  })
})

describe('heldAfter', () => {
  const blocks = (chars: number): unknown => [{ text: 'x'.repeat(chars) }]
  const walkOf = (chars: number): number => heldBytes(blocks(chars))

  it('walks the blocks at a first read', () => {
    expect(heldAfter(undefined, blocks(1000), 5000, 7)).toEqual({ bytes: walkOf(1000) + 7, walked: walkOf(1000), walkedAt: 5000 })
  })

  it('counts what the file gained in full, twice over, until that is as much as the walk found', () => {
    const first = heldAfter(undefined, blocks(1_000_000), 10_000_000, 0)
    // The blocks grew by far less than the file did: the count does not know yet.
    const grown = heldAfter(first, blocks(1_000_100), 10_400_000, 3)
    expect(grown).toEqual({ bytes: first.walked + 800_000 + 3, walked: first.walked, walkedAt: 10_000_000 })
    // Counted from the walk each time, not from the last read: appends do not add up twice.
    const more = heldAfter(grown, blocks(1_000_200), 10_900_000, 0)
    expect(more).toEqual({ bytes: first.walked + 1_800_000, walked: first.walked, walkedAt: 10_000_000 })
    const walkedAgain = heldAfter(more, blocks(1_000_300), 11_100_000, 0)
    expect(walkedAgain).toEqual({ bytes: walkOf(1_000_300), walked: walkOf(1_000_300), walkedAt: 11_100_000 })
  })

  it('walks a small entry again once the file gained 128 KB', () => {
    const first = heldAfter(undefined, blocks(10), 1000, 0)
    const at = (gained: number): number => heldAfter(first, blocks(20), 1000 + gained, 0).walkedAt
    expect(at(128 * 1024)).toBe(1000)
    expect(at(128 * 1024 + 1)).toBe(1000 + 128 * 1024 + 1)
  })

  it('walks again when the file is shorter than at the last walk', () => {
    const first = heldAfter(undefined, blocks(10), 1000, 0)
    expect(heldAfter(first, blocks(5), 400, 0)).toEqual({ bytes: walkOf(5), walked: walkOf(5), walkedAt: 400 })
  })

  it('a long transcript is not walked at every append', async () => {
    const { reader: traces, dir } = reader({})
    const file = path.join(dir, 'long.jsonl')
    write(file, [...exchange('a', 2, 100, T0), user('b-u', 'p'.repeat(800_000), T0 + 50), reply('b-r', 'ok', T0 + 51)])
    const walkedAt = (): number => (traces as unknown as { cache: Map<string, { held: { walkedAt: number } }> }).cache.get(file)?.held.walkedAt ?? -1
    await traces.documentOf(file)
    const first = walkedAt()
    expect(first).toBeGreaterThan(800_000)
    let walks = 0
    let last = first
    for (let i = 0; i < 200; i += 1) {
      appendFileSync(file, `${exchange(`n${i}`, 1, 2000, T0 + 100 + 10 * i).join('\n')}\n`)
      await traces.documentOf(file)
      if (walkedAt() !== last) walks += 1
      last = walkedAt()
    }
    // 200 appends of 2.7 KB each, 0.54 MB together, against 1.6 MB the walk found: none yet.
    expect(walks).toBe(0)
    expect(traces.memoStats().heldBytes).toBeGreaterThan(1_600_000)
  })
})

describe('the block cache', () => {
  /** A file large on disk and small in blocks: 3 results of 100 KB, shown as 160 characters each. */
  const heavy = (dir: string, name: string): string => {
    const file = path.join(dir, `${name}.jsonl`)
    write(file, exchange(name, 3, 100_000, T0))
    return file
  }
  /** A file whose blocks hold what it holds: a prompt and a reply of 100 KB each. */
  const wordy = (dir: string, name: string): string => {
    const file = path.join(dir, `${name}.jsonl`)
    write(file, [user(`${name}-u`, 'p'.repeat(100_000), T0), reply(`${name}-r`, 'q'.repeat(100_000), T0 + 1)])
    return file
  }

  it('keeps files that are large on disk and small in blocks', async () => {
    // A budget of 200 KB held. Eight files of 300 KB each are 2.4 MB of files and a few KB of blocks.
    const { reader: traces, dir } = reader({ maxBytes: 200_000, minResidencyMs: 0 })
    const files = Array.from({ length: 8 }, (_, i) => heavy(dir, `h${i}`))
    for (const file of files) await traces.documentOf(file)
    for (const file of files) await traces.documentOf(file)
    const stats = traces.memoStats()
    expect(stats.files).toBe(8)
    expect(stats.fileBytes).toBeGreaterThan(2_400_000)
    expect(stats.heldBytes).toBeLessThan(40_000)
    expect(stats.wholeReads).toBe(8)
    expect(stats.rereads).toBe(0)
    expect(stats.evictions).toBe(0)
  })

  it('lets go of files whose blocks hold more than the budget, the oldest first', async () => {
    // Each holds 400 KB (200 000 characters at two bytes): the budget holds two of them.
    const { reader: traces, dir } = reader({ maxBytes: 1_000_000, keepNewest: 1, minResidencyMs: 0 })
    const files = Array.from({ length: 4 }, (_, i) => wordy(dir, `w${i}`))
    for (const file of files) await traces.documentOf(file)
    expect(traces.memoStats()).toMatchObject({ files: 2, wholeReads: 4, rereads: 0, evictions: 2 })
    // The newest two are still held; the oldest is read whole again, and counted as such.
    await traces.documentOf(files[3])
    await traces.documentOf(files[2])
    expect(traces.memoStats()).toMatchObject({ wholeReads: 4, rereads: 0 })
    await traces.documentOf(files[0])
    const stats = traces.memoStats()
    expect(stats).toMatchObject({ files: 2, wholeReads: 5, rereads: 1, evictions: 3 })
    expect(stats.rereadBytes).toBeGreaterThan(200_000)
    expect(stats.wholeReadBytes).toBeGreaterThan(1_000_000)
  })

  it('lets go of the file that is cheapest to read again, not the one asked for longest ago', async () => {
    // One file large on disk and small in blocks, asked for first; then three that hold 400 KB each.
    const { reader: traces, dir } = reader({ maxBytes: 1_000_000, keepNewest: 1, minResidencyMs: 0 })
    const large = heavy(dir, 'large')
    await traces.documentOf(large)
    const words = Array.from({ length: 3 }, (_, i) => wordy(dir, `v${i}`))
    for (const file of words) await traces.documentOf(file)
    // The oldest is the large one; what went is the oldest of the three that free the budget.
    expect(traces.memoStats()).toMatchObject({ files: 3, wholeReads: 4, rereads: 0, evictions: 1 })
    await traces.documentOf(large)
    expect(traces.memoStats()).toMatchObject({ wholeReads: 4, rereads: 0 })
    await traces.documentOf(words[0])
    expect(traces.memoStats()).toMatchObject({ wholeReads: 5, rereads: 1 })
    // And the large one is still there after that, with the two newest.
    await traces.documentOf(large)
    expect(traces.memoStats()).toMatchObject({ files: 3, wholeReads: 5, rereads: 1 })
  })

  it('counts an entry by what it holds after an append too', async () => {
    const { reader: traces, dir } = reader({ maxBytes: 1_000_000, keepNewest: 1, minResidencyMs: 0 })
    const grows = heavy(dir, 'grows')
    const other = heavy(dir, 'other')
    await traces.documentOf(other)
    await traces.documentOf(grows)
    expect(traces.memoStats().files).toBe(2)
    // What it gains is held in full: a prompt of 600 000 characters is 1.2 MB of blocks.
    appendFileSync(grows, `${user('grows-u2', 'p'.repeat(600_000), T0 + 500)}\n`)
    await traces.documentOf(grows)
    const stats = traces.memoStats()
    expect(stats.files).toBe(1)
    expect(stats.evictions).toBe(1)
    expect(stats.heldBytes).toBeGreaterThan(1_200_000)
  })

  it('counts the half-written last line an entry keeps beside its blocks', async () => {
    const { reader: traces, dir } = reader({})
    const file = path.join(dir, 'half.jsonl')
    write(file, exchange('a', 1, 100, T0))
    await traces.documentOf(file)
    const whole = traces.memoStats().heldBytes
    // A record still being written: 300 KB of it are there, its end and its newline are not.
    appendFileSync(file, toolResult('a-t9', T0 + 50, 'h'.repeat(300_000)).slice(0, -20))
    await traces.documentOf(file)
    const gained = traces.memoStats().heldBytes - whole
    expect(gained).toBeGreaterThan(300_000)
    expect(gained).toBeLessThan(301_000)
  })

  it('holds no more files than its cap', async () => {
    const { reader: traces, dir } = reader({ maxCount: 3, minResidencyMs: 0 })
    for (let i = 0; i < 5; i += 1) await traces.documentOf(heavy(dir, `c${i}`))
    expect(traces.memoStats()).toMatchObject({ files: 3, evictions: 2 })
  })

  it('does not let go of an entry asked for a moment ago', async () => {
    const { reader: traces, dir } = reader({ maxBytes: 1_000_000, keepNewest: 1, minResidencyMs: 60_000 })
    for (let i = 0; i < 4; i += 1) await traces.documentOf(wordy(dir, `p${i}`))
    expect(traces.memoStats()).toMatchObject({ files: 4, evictions: 0 })
  })
})

describe('WholeReads', () => {
  it('tells a second whole read of a file from a first', () => {
    const reads = new WholeReads()
    reads.read('/a', 100)
    reads.read('/b', 50)
    expect(reads.counts()).toEqual({ wholeReads: 2, wholeReadBytes: 150, rereads: 0, rereadBytes: 0 })
    reads.read('/a', 120)
    reads.read('/a', 130)
    expect(reads.counts()).toEqual({ wholeReads: 4, wholeReadBytes: 400, rereads: 2, rereadBytes: 250 })
  })
})
