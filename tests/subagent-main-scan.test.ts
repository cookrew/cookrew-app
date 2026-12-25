import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { mainSignalsOf, parseLines, timeOf, type MainSignals } from '../src/main/subagents'
import { holdsMark, MARK_BYTES, markAfter, readAppended, scanMain, type ScanSizes } from '../src/main/subagent-main-scan'

const dir = mkdtempSync(path.join(tmpdir(), 'sms-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

/** Small sizes, so files of a few kilobytes go through every doubling and reach the cap. */
const SMALL: ScanSizes = { tail: 1024, max: 16 * 1024, piece: 700 }
const noPause = async (): Promise<void> => undefined

/** The span read as the reader read it before (subagents.ts · readSpan, 2026-12-06). */
async function oldReadSpan(file: string, from: number, to: number, skipFirst = false): Promise<{ lines: string[]; end: number }> {
  try {
    const handle = await open(file, 'r')
    try {
      const buffer = Buffer.alloc(to - from)
      await handle.read(buffer, 0, buffer.length, from)
      const last = buffer.lastIndexOf(0x0a)
      if (last < 0) return { lines: [], end: from }
      const lines = buffer.subarray(0, last).toString('utf8').split('\n')
      return { lines: skipFirst ? lines.slice(1) : lines, end: from + last + 1 }
    } finally {
      await handle.close()
    }
  } catch {
    return { lines: [], end: from }
  }
}

/** The cold open as the reader did it before: the span doubled, read and parsed whole at every size. */
async function oldScan(file: string, size: number, processStartedAt: number | null, sizes: ScanSizes): Promise<{ signals: MainSignals; end: number }> {
  let signals: MainSignals = mainSignalsOf([])
  let end = size
  for (let chunk = sizes.tail; ; chunk *= 2) {
    const from = Math.max(0, size - chunk)
    const span = await oldReadSpan(file, from, size, from > 0)
    const lastChunk = from === 0 || chunk >= sizes.max
    if (processStartedAt !== null && !lastChunk) {
      const first = parseLines(span.lines.slice(0, 10))
        .map(timeOf)
        .find((at) => at !== null)
      if (first === undefined || first > processStartedAt) continue
    }
    signals = mainSignalsOf(span.lines)
    end = span.end
    if (lastChunk || signals.turnStart !== null) break
  }
  return { signals, end }
}

/** Signals as plain lists, so a comparison also holds the order things were met in. */
const plain = (s: MainSignals): unknown => ({
  turnStart: s.turnStart,
  notified: [...s.notified],
  returned: [...s.returned],
  monitors: [...s.monitors],
  pendingTasks: [...s.pendingTasks],
  resumed: [...s.resumed]
})

function seeded(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state / 0x100000000
  }
}

const T0 = Date.parse('2026-12-01T00:00:00.000Z')

/** A transcript of every kind of line the fold reads, and of lines it must pass over. */
function transcriptOf(random: () => number, lines: number): { text: string; first: number; last: number; times: number[] } {
  const pick = <T>(items: readonly T[]): T => items[Math.floor(random() * items.length)]
  const out: string[] = []
  const calls: string[] = []
  const tasks: string[] = []
  const times: number[] = []
  let now = T0
  /** Lines left of a stretch that says no time: the first ten lines of a span may be all of them. */
  let silent = 0
  const stamped = (rec: Record<string, unknown>): string => {
    if (silent > 0 || random() < 0.1) return JSON.stringify(rec)
    times.push(now)
    return JSON.stringify({ ...rec, timestamp: new Date(now).toISOString() })
  }
  for (let n = 0; n < lines; n += 1) {
    now += 1 + Math.floor(random() * 60_000)
    if (silent > 0) silent -= 1
    else if (random() < 0.06) silent = 7 + Math.floor(random() * 6)
    const kind = silent > 0 && random() < 0.5 ? 0.7 : random()
    if (kind < 0.07) {
      const text = pick(['go on', '继续处理还没解决的', '<system-reminder>not a prompt</system-reminder>', '  '])
      out.push(stamped({ type: 'user', message: { role: 'user', content: text }, ...(random() < 0.2 ? { origin: { kind: pick(['human', 'scheduled']) } } : {}) }))
    } else if (kind < 0.27) {
      const id = `toolu_${n}`
      calls.push(id)
      out.push(stamped({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name: pick(['Bash', 'Monitor', 'Read', 'Agent']), input: { description: `call ${n}` } }] } }))
    } else if (kind < 0.52) {
      const id = calls.length > 0 && random() < 0.85 ? pick(calls) : `toolu_unseen_${n}`
      const task = `task${n}`
      const result = pick<Record<string, unknown> | undefined>([
        undefined,
        { backgroundTaskId: task },
        { taskId: task, timeoutMs: pick([null, 60_000, 3_600_000]) },
        { status: 'async_launched' },
        { resumedAgentId: `agent${Math.floor(random() * 4)}` },
        { task_type: 'local_bash', task_id: tasks.length > 0 ? pick(tasks) : task },
        { stdout: 'x'.repeat(Math.floor(random() * 2500)) }
      ])
      if (result && ('backgroundTaskId' in result || 'taskId' in result)) tasks.push(task)
      out.push(stamped({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, ...(random() < 0.2 ? { is_error: true } : {}) }] }, ...(result ? { toolUseResult: result } : {}) }))
    } else if (kind < 0.64) {
      const id = random() < 0.7 && tasks.length > 0 ? pick(tasks) : `agent${Math.floor(random() * 4)}`
      const body = pick([`<status>${pick(['completed', 'failed', 'killed', 'stopped'])}</status>`, `<event>${pick(['a line matched', '[Monitor expired after 30m]'])}</event>`])
      const use = random() < 0.3 && calls.length > 0 ? `<tool-use-id>${pick(calls)}</tool-use-id>` : ''
      const notice = `<task-notification><task-id>${id}</task-id>${use}${body}</task-notification>`
      out.push(random() < 0.3 ? stamped({ type: 'queue-operation', operation: 'enqueue', content: notice }) : stamped({ type: 'user', message: { content: [{ type: 'text', text: notice }] } }))
    } else if (kind < 0.74) {
      out.push(pick(['', '   ', 'not json at all', '[1,2,3]', '42', '{"unterminated":', '\r']))
    } else {
      const size = random() < 0.08 ? 3000 + Math.floor(random() * 9000) : Math.floor(random() * 600)
      out.push(stamped({ type: pick(['system', 'summary', 'attachment']), text: pick(['x', '字', 'é']).repeat(size) }))
    }
  }
  const whole = out.join('\n')
  // Most transcripts end on a newline; some are caught with a line half written, some with none at all.
  const end = random()
  const text = lines === 0 ? '' : end < 0.7 ? `${whole}\n` : end < 0.95 ? `${whole}\n{"type":"user","timestamp":"2026-12-25T00:00:00.000Z","mess` : whole
  return { text, first: T0, last: now, times }
}

/** Where each line of the text starts, in bytes. */
function lineStarts(bytes: Buffer): number[] {
  const starts = [0]
  for (let at = bytes.indexOf(0x0a); at >= 0; at = bytes.indexOf(0x0a, at + 1)) starts.push(at + 1)
  return starts
}

describe('scanMain', () => {
  it('settles on the span the doubling settled on, and says of it what the doubling said', async () => {
    const random = seeded(777)
    const file = path.join(dir, 'random.jsonl')
    let doublings = 0
    let capped = 0
    let onALine = 0
    for (let round = 0; round < 600; round += 1) {
      const made = transcriptOf(random, Math.floor(random() * 90))
      writeFileSync(file, made.text)
      const bytes = Buffer.from(made.text)
      const size = bytes.length
      // The first span: any size, or one whose cut falls on a line's first byte (that line is dropped whole).
      const starts = lineStarts(bytes).filter((at) => at > 0 && at < size)
      const aligned = random() < 0.5 && starts.length > 0
      const tail = aligned ? size - starts[Math.floor(random() * starts.length)] : 200 + Math.floor(random() * 3000)
      const sizes: ScanSizes = { tail, max: tail * 2 ** Math.floor(random() * 5), piece: 700 }
      // The live process: none, started at the very time a line says (the span that begins there is enough), or any time.
      const started = random()
      const processStartedAt =
        started < 0.3 ? null
          : started < 0.7 && made.times.length > 0 ? made.times[Math.floor(random() * made.times.length)]
            : started < 0.8 ? made.first - 1000
              : started < 0.92 ? made.first + Math.floor(random() * (made.last - made.first + 1))
                : made.last + 1000
      const before = await oldScan(file, size, processStartedAt, sizes)
      const now = await scanMain(file, size, processStartedAt, noPause, sizes)
      const said = `round ${round}, size ${size}, tail ${sizes.tail}, max ${sizes.max}, started ${processStartedAt}`
      expect(now, said).not.toBeNull()
      expect(now?.end, said).toBe(before.end)
      expect(plain(now?.signals ?? mainSignalsOf([])), said).toEqual(plain(before.signals))
      const marked = bytes.subarray(Math.max(0, before.end - MARK_BYTES), before.end)
      expect(now?.mark, said).toBe(marked.length === 0 ? null : marked.toString('hex'))
      if (size > 2 * sizes.tail) doublings += 1
      if (size > sizes.max) capped += 1
      if (aligned) onALine += 1
    }
    // The comparison means something only if the files went past the first span and past the cap.
    expect(doublings).toBeGreaterThan(200)
    expect(capped).toBeGreaterThan(100)
    expect(onALine).toBeGreaterThan(200)
  }, 120_000)

  it('asks a span\'s first ten lines for a time, as the doubling did', async () => {
    const file = path.join(dir, 'ten.jsonl')
    const at = (ms: number): string => new Date(T0 + ms).toISOString()
    const early = [
      JSON.stringify({ type: 'assistant', timestamp: at(1), message: { content: [{ type: 'tool_use', id: 'toolu_m', name: 'Monitor', input: { description: 'watch' } }] } }),
      JSON.stringify({ type: 'user', timestamp: at(2), toolUseResult: { taskId: 'mon1', timeoutMs: null }, message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_m' }] } })
    ]
    const found: number[] = []
    for (const silent of [8, 9, 10, 11]) {
      // The first span: a line the cut drops, `silent` lines that say no time, one that does, the prompt.
      const tailLines = ['{"type":"system"}', ...Array.from({ length: silent }, () => '{"type":"system"}'), JSON.stringify({ type: 'system', timestamp: at(10) }), JSON.stringify({ type: 'user', timestamp: at(11), message: { content: 'go' } })]
      const tail = tailLines.map((line) => `${line}\n`).join('')
      const text = `${early.map((line) => `${line}\n`).join('')}${'{"type":"system"}\n'.repeat(400)}${tail}`
      writeFileSync(file, text)
      const sizes: ScanSizes = { tail: tail.length, max: tail.length * 64, piece: 700 }
      const before = await oldScan(file, text.length, T0 + 20, sizes)
      const now = await scanMain(file, text.length, T0 + 20, noPause, sizes)
      expect(plain(now?.signals ?? mainSignalsOf([])), `${silent} silent lines`).toEqual(plain(before.signals))
      found.push(before.signals.monitors.size)
    }
    // Nine silent lines: the tenth says a time before the process started, and the first span is enough.
    // Ten: no time among the first ten, so the span grows until it reaches the monitor.
    expect(found).toEqual([0, 0, 1, 1])
  })

  it('says what the doubling said of a file with no newline, of an empty one, of one line', async () => {
    const file = path.join(dir, 'edges.jsonl')
    const prompt = JSON.stringify({ type: 'user', timestamp: '2026-12-01T00:00:00.000Z', message: { content: 'go' } })
    const cases = ['', prompt, `${prompt}\n`, 'x'.repeat(5000), `${'x'.repeat(5000)}\n`, `${prompt}\n${'y'.repeat(40_000)}`, `\n\n\n`, `${'\n'.repeat(30)}${prompt}\n`]
    for (const text of cases) {
      for (const processStartedAt of [null, T0 - 1, T0, T0 + 1]) {
        writeFileSync(file, text)
        const before = await oldScan(file, text.length, processStartedAt, SMALL)
        const now = await scanMain(file, text.length, processStartedAt, noPause, SMALL)
        const said = `${text.length} bytes, started ${processStartedAt}`
        expect(now?.end, said).toBe(before.end)
        expect(plain(now?.signals ?? mainSignalsOf([])), said).toEqual(plain(before.signals))
      }
    }
  })

  it('reads nothing of what is appended while it scans', async () => {
    const random = seeded(31)
    const file = path.join(dir, 'growing.jsonl')
    const made = transcriptOf(random, 80)
    writeFileSync(file, made.text)
    const size = Buffer.byteLength(made.text)
    const before = await oldScan(file, size, null, SMALL)
    let pauses = 0
    const now = await scanMain(
      file,
      size,
      null,
      async () => {
        pauses += 1
        appendFileSync(file, `${JSON.stringify({ type: 'user', timestamp: '2026-12-25T01:00:00.000Z', message: { content: 'a prompt sent while the scan ran' } })}\n`)
      },
      SMALL
    )
    expect(now?.end).toBe(before.end)
    expect(plain(now?.signals ?? mainSignalsOf([]))).toEqual(plain(before.signals))
    expect(pauses).toBe(0)
  })

  it('lets go of the thread while it parses a long span', async () => {
    const file = path.join(dir, 'long.jsonl')
    const line = `${JSON.stringify({ type: 'system', timestamp: '2026-12-01T00:00:00.000Z', text: 'x'.repeat(1000) })}\n`
    writeFileSync(file, line.repeat(3000))
    let pauses = 0
    const now = await scanMain(file, line.length * 3000, null, async () => void (pauses += 1))
    expect(now?.end).toBe(line.length * 3000)
    // 3 MB of lines, a pause every 256 KB.
    expect(pauses).toBeGreaterThanOrEqual(10)
  })

  it('says nothing of a file it cannot read', async () => {
    expect(await scanMain(path.join(dir, 'never-written.jsonl'), 4096, null, noPause, SMALL)).toBeNull()
    const file = path.join(dir, 'shorter.jsonl')
    writeFileSync(file, '{"type":"system"}\n')
    // The size taken before the file was cut short: the bytes are no longer there.
    expect(await scanMain(file, 4096, null, noPause, SMALL)).toBeNull()
  })
})

describe('readAppended', () => {
  it('says of what was appended what one read of it said, however it is cut in pieces', async () => {
    const random = seeded(4242)
    const file = path.join(dir, 'appended.jsonl')
    let pieces = 0
    for (let round = 0; round < 300; round += 1) {
      const made = transcriptOf(random, 5 + Math.floor(random() * 60))
      writeFileSync(file, made.text)
      const bytes = Buffer.from(made.text)
      const starts = [0]
      for (let at = bytes.indexOf(0x0a); at >= 0; at = bytes.indexOf(0x0a, at + 1)) starts.push(at + 1)
      const from = starts[Math.floor(random() * starts.length)]
      const to = random() < 0.6 ? bytes.length : from + Math.floor(random() * (bytes.length - from + 1))
      const held = mainSignalsOf(bytes.subarray(0, from).toString('utf8').split('\n'))
      const span = await oldReadSpan(file, from, to)
      const before = { signals: mainSignalsOf(span.lines, held), end: span.end }
      const now = await readAppended(file, from, to, held, noPause, SMALL)
      expect(now.end, `round ${round}`).toBe(before.end)
      expect(plain(now.signals), `round ${round}`).toEqual(plain(before.signals))
      // The mark is the end of what was read: up to MARK_BYTES of it, whatever pieces it came in.
      const marked = bytes.subarray(Math.max(from, before.end - MARK_BYTES), before.end)
      expect(now.mark ?? '', `round ${round}`).toBe(marked.toString('hex'))
      if (to - from > 2 * SMALL.piece) pieces += 1
    }
    expect(pieces).toBeGreaterThan(100)
  }, 120_000)

  it('leaves what it could not read for the next read', async () => {
    const held = mainSignalsOf([])
    const now = await readAppended(path.join(dir, 'never-written.jsonl'), 10, 500, held, noPause, SMALL)
    expect(now).toEqual({ signals: held, end: 10, mark: null })
  })
})

describe('markAfter', () => {
  it('is the end of what the file holds before the offset, however little the last read was', () => {
    const before = 'ab'.repeat(MARK_BYTES)
    expect(markAfter(before, null)).toBe(before)
    expect(markAfter(null, '0a')).toBe('0a')
    expect(markAfter(before, 'cd'.repeat(MARK_BYTES))).toBe('cd'.repeat(MARK_BYTES))
    expect(markAfter(before, '7d0a')).toBe(`${'ab'.repeat(MARK_BYTES - 2)}7d0a`)
    expect(markAfter('7b', '7d0a')).toBe('7b7d0a')
  })
})

describe('holdsMark', () => {
  it('knows the file again by the bytes before the offset, and a rewritten one as another', async () => {
    const file = path.join(dir, 'marked.jsonl')
    const text = `${JSON.stringify({ type: 'system', text: 'one' })}\n${JSON.stringify({ type: 'system', text: 'two' })}\n`
    writeFileSync(file, text)
    const scan = await scanMain(file, text.length, null, noPause, SMALL)
    expect(scan?.end).toBe(text.length)
    expect(await holdsMark(file, text.length, scan?.mark ?? null)).toBe(true)
    appendFileSync(file, 'more\n')
    expect(await holdsMark(file, text.length, scan?.mark ?? null)).toBe(true)
    writeFileSync(file, text.replace('two', 'TWO'))
    expect(await holdsMark(file, text.length, scan?.mark ?? null)).toBe(false)
    writeFileSync(file, 'x\n')
    expect(await holdsMark(file, text.length, scan?.mark ?? null)).toBe(false)
    expect(await holdsMark(file, 0, null)).toBe(true)
    expect(await holdsMark(file, 2, null)).toBe(false)
  })
})
