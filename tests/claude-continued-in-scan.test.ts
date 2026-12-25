// Perf 2026-12-25: the search for a session file's last continuation marker
// decoded and split every chunk it read (1.3 GB of strings for one cold sweep
// of 180 cards). It now looks for the marker's bytes and decodes only a line
// that holds them. What it finds must be what the old search found, quirks
// included: the old search is kept here, word for word, as the reference.
import { closeSync, mkdtempSync, openSync, readSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { continuedInOf, scanContinuedIn } from '../src/main/claude-continued-in'

const SESSION_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** What a list of lines says, as it was read before 2026-12-25. */
function oldContinuedInOf(lines: readonly string[]): string | null {
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i]
    if (!line.includes('"continued-in"')) continue
    try {
      const entry = JSON.parse(line) as { type?: unknown; continuedInSessionId?: unknown }
      if (entry.type !== 'continued-in') continue
      const next = entry.continuedInSessionId
      return typeof next === 'string' && SESSION_UUID_RE.test(next) ? next : null
    } catch {
      continue
    }
  }
  return null
}

const dir = mkdtempSync(path.join(tmpdir(), 'cookrew-continued-scan-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

/** The search as it was before 2026-12-25, with the chunk size as a parameter. */
function oldScan(fd: number, floor: number, size: number, chunkBytes: number): string | null {
  let end = size
  let carry = ''
  while (end > floor) {
    const start = Math.max(floor, end - chunkBytes)
    const buffer = Buffer.alloc(end - start)
    readSync(fd, buffer, 0, end - start, start)
    const lines = (buffer.toString('utf8') + carry).split('\n')
    carry = start > floor ? (lines.shift() ?? '') : ''
    const found = oldContinuedInOf(lines)
    if (found) return found
    end = start
  }
  return null
}

/** A small generator with a seed: a failing round can be run again. */
function random(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state / 0x100000000
  }
}

const IDS = [
  '413c8c39-60cf-4d5a-8fb2-961f1445bfee',
  '176cfe9f-a225-40c9-b6c1-fa7c6d27af16',
  '9703d0f7-1057-43aa-80d9-c467077ed119',
  'AAAAAAAA-0000-4000-8000-00000000000F'
]
const WORDS = ['plain', 'héllo', '续接标记', '🙂 emoji', 'tab\tquote"', 'back\\slash', 'x'.repeat(70), '«»', '"continued-in"']

function lineOf(rand: () => number): string {
  const pick = <T>(list: readonly T[]): T => list[Math.floor(rand() * list.length)]
  const text = (): string => Array.from({ length: 1 + Math.floor(rand() * 4) }, () => pick(WORDS)).join(' ')
  const kind = rand()
  // A marker that names a session.
  if (kind < 0.1) return JSON.stringify({ type: 'continued-in', sessionId: pick(IDS), continuedInSessionId: pick(IDS), note: text() })
  // A marker that names none: it ends the search of its chunk.
  if (kind < 0.16) return JSON.stringify({ type: 'continued-in', continuedInSessionId: pick(['../etc', '', 'not-an-id', `${pick(IDS)}é`]) })
  if (kind < 0.19) return JSON.stringify({ type: 'continued-in', continuedInSessionId: 7 })
  // Lines that hold the marker's text and are no marker. The text is there as it is in a marker,
  // a whole JSON word: inside a longer one its quotes are escaped, and it is not the same bytes.
  if (kind < 0.27) return JSON.stringify({ type: 'assistant', kind: 'continued-in', message: { content: text() }, continuedInSessionId: pick(IDS) })
  if (kind < 0.3) return JSON.stringify({ type: 'continued-inx', continuedInSessionId: pick(IDS), also: 'continued-in' })
  if (kind < 0.34) return `{"type":"continued-in","continuedInSessionId":"${pick(IDS)}"`
  if (kind < 0.37) return `not json "continued-in" ${text()}`
  // A marker after something else on its line: the line is no marker, its end alone would be one.
  if (kind < 0.43) return `${text()} ${JSON.stringify({ type: 'continued-in', continuedInSessionId: pick(IDS) })}`
  if (kind < 0.47) return `  ${JSON.stringify({ type: 'continued-in', continuedInSessionId: pick(IDS) })}\r`
  if (kind < 0.5) return ''
  if (kind < 0.56) return JSON.stringify({ type: 'user', message: { content: 'y'.repeat(Math.floor(rand() * 900)) + text() } })
  return JSON.stringify({ type: pick(['user', 'assistant', 'system']), message: { content: text() } })
}

function fileOf(rand: () => number): Buffer {
  const lines = Array.from({ length: Math.floor(rand() * 40) }, () => lineOf(rand))
  const end = rand() < 0.3 ? '' : '\n'
  return Buffer.from(lines.join('\n') + (lines.length > 0 ? end : ''), 'utf8')
}

describe('what a list of lines says of a continuation', () => {
  it('is what it said before, for any lines', () => {
    const rand = random(7)
    for (let round = 0; round < 3000; round += 1) {
      const lines = Array.from({ length: Math.floor(rand() * 6) }, () => lineOf(rand))
      expect(continuedInOf(lines)).toBe(oldContinuedInOf(lines))
    }
  })
})

describe('the last continuation marker, looked for in the bytes', () => {
  it('finds what the decoded search found, for any file, floor and chunk size', () => {
    const rand = random(20261225)
    const file = path.join(dir, 'random.jsonl')
    let markers = 0
    let none = 0
    for (let round = 0; round < 1500; round += 1) {
      const bytes = fileOf(rand)
      writeFileSync(file, bytes)
      const fd = openSync(file, 'r')
      try {
        for (let ask = 0; ask < 4; ask += 1) {
          const chunk = 1 + Math.floor(rand() * (ask % 2 === 0 ? 48 : 700))
          // A floor anywhere, in the middle of a line or of a character too; a size short of the file's.
          const size = rand() < 0.2 ? Math.floor(rand() * (bytes.length + 1)) : bytes.length
          const floor = rand() < 0.5 ? 0 : Math.floor(rand() * (size + 1))
          const before = oldScan(fd, floor, size, chunk)
          const now = scanContinuedIn(fd, floor, size, chunk)
          if (now !== before) {
            throw new Error(`round ${round}: chunk ${chunk}, floor ${floor}, size ${size} of ${bytes.length}: was ${before}, is ${now}`)
          }
          if (before === null) none += 1
          else markers += 1
        }
      } finally {
        closeSync(fd)
      }
    }
    // The rounds must have asked both questions many times, or they proved nothing.
    expect(markers).toBeGreaterThan(1000)
    expect(none).toBeGreaterThan(1000)
  }, 120_000)

  const scan = (text: string, chunk: number, floor = 0): { before: string | null; now: string | null } => {
    const file = path.join(dir, 'crafted.jsonl')
    const bytes = Buffer.from(text, 'utf8')
    writeFileSync(file, bytes)
    const fd = openSync(file, 'r')
    try {
      return { before: oldScan(fd, floor, bytes.length, chunk), now: scanContinuedIn(fd, floor, bytes.length, chunk) }
    } finally {
      closeSync(fd)
    }
  }
  const marker = (to: string): string => JSON.stringify({ type: 'continued-in', continuedInSessionId: to })
  const [A, B] = IDS

  it('the newest marker wins, across chunks', () => {
    const text = `${marker(A)}\n${'{"type":"user"}\n'.repeat(30)}${marker(B)}\n{"type":"user"}\n`
    for (const chunk of [7, 64, 1 << 20]) expect(scan(text, chunk)).toEqual({ before: B, now: B })
  })

  it('a marker that names no session ends the search of its chunk, and of that chunk alone', () => {
    const bad = marker('../etc')
    // In one chunk the valid marker before the bad one is not reached; in small chunks it is.
    const text = `${marker(A)}\n${'{"type":"assistant"}\n'.repeat(20)}${bad}\n`
    expect(scan(text, 1 << 20)).toEqual({ before: null, now: null })
    expect(scan(text, 64)).toEqual({ before: A, now: A })
  })

  it('a line longer than many chunks is read whole', () => {
    const long = JSON.stringify({ type: 'continued-in', pad: 'p'.repeat(5000), continuedInSessionId: A })
    for (const chunk of [16, 333, 4096]) {
      expect(scan(`{"type":"user"}\n${long}\n{"type":"user"}\n`, chunk)).toEqual({ before: A, now: A })
      expect(scan(`${long}`, chunk)).toEqual({ before: A, now: A })
    }
  })

  it('a line cut by the floor is read as the piece it is', () => {
    const text = `${marker(A)}\n{"type":"user"}\n`
    // From the middle of the marker's line: the piece is no marker.
    expect(scan(text, 1 << 20, 10)).toEqual({ before: null, now: null })
    expect(scan(text, 8, 10)).toEqual({ before: null, now: null })
    expect(scan(text, 8, 0)).toEqual({ before: A, now: A })
  })

  it('the text in a line that is no marker is passed over, however often it is there', () => {
    const noise = JSON.stringify({ type: 'assistant', continuedInSessionId: A, tags: Array.from({ length: 40 }, () => 'continued-in') })
    expect(noise.split('"continued-in"').length).toBe(41)
    const text = `${marker(B)}\n${`${noise}\n`.repeat(12)}`
    for (const chunk of [50, 900, 1 << 20]) expect(scan(text, chunk)).toEqual({ before: B, now: B })
  })

  it('a span of 16 MB with no marker is searched in a few milliseconds', () => {
    const file = path.join(dir, 'large.jsonl')
    const line = `${JSON.stringify({ type: 'assistant', message: { content: 'the "user" said hello, 你好 '.repeat(40) } })}\n`
    const block = Buffer.from(line.repeat(Math.ceil((1 << 20) / line.length)), 'utf8')
    writeFileSync(file, Buffer.concat(Array.from({ length: 16 }, () => block)))
    const fd = openSync(file, 'r')
    try {
      const size = block.length * 16
      const time = (fn: () => unknown): number => {
        let best = Infinity
        for (let i = 0; i < 3; i += 1) {
          const t0 = performance.now()
          fn()
          best = Math.min(best, performance.now() - t0)
        }
        return best
      }
      const before = time(() => expect(oldScan(fd, 0, size, 256 * 1024)).toBeNull())
      const now = time(() => expect(scanContinuedIn(fd, 0, size)).toBeNull())
      // Twice as fast is far below what is measured (3 to 4 times), and clear of a busy machine's noise.
      expect(now * 2).toBeLessThan(before)
    } finally {
      closeSync(fd)
    }
  }, 60_000)
})
