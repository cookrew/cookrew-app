// A CARD'S TURNS, KEPT WHILE ITS TRANSCRIPTS STAND (main/kept-turns.ts).
//
// Two services read the SAME transcript through the real reader and the real
// parsers: one keeps what it answered, the other never does. Whatever is done
// to the transcript, they must answer GET /turns alike, to the byte; and the
// one that keeps must not read a transcript that said nothing new.

import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, truncateSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  createKeptTurns,
  KEPT_GROWTH_MAX_BYTES,
  KEPT_MAX_AGE_MS,
  KEPT_QUIET_MS,
  keptTurnsEnabled,
  keptTurnsFileFor,
  sweepKeptTurns,
  type KeptAnswer,
  type KeptIndexFacts,
  type KeptTail
} from '../src/main/kept-turns'
import { writeMark } from '../src/main/marks'
import { WorkspaceStore } from '../src/main/store'
import { streamTurnHistory } from '../src/main/stream-adapters'
import type { StreamChain } from '../src/main/stream-chain'
import { FINALITY_SPAN_BACKOFF_BYTES, type FinalityDeps } from '../src/main/stream-finality'
import { createStreamService, type StreamService } from '../src/main/stream-service'
import { TraceReader, type TraceKind } from '../src/main/trace'
import { claudeProjectSlug } from '../src/shared/claude-fork'
import type { TerminalNodeData } from '../src/shared/model'
import type { TurnRecord } from '../src/shared/turn'

const T0 = Date.parse('2026-12-25T09:00:00.000Z')
const iso = (ms: number): string => new Date(T0 + ms).toISOString()
const SESSION = '11111111-2222-3333-4444-555555555555'

const prompt = (uuid: string, text: string, ms: number): string =>
  JSON.stringify({ type: 'user', uuid, timestamp: iso(ms), message: { role: 'user', content: text } })
const reply = (text: string, ms: number, stop: string | null): string =>
  JSON.stringify({ type: 'assistant', timestamp: iso(ms), message: { role: 'assistant', content: [{ type: 'text', text }], stop_reason: stop } })
/** What Claude Code writes when nothing is being said. */
const atRest = (ms: number): string[] => [
  JSON.stringify({ type: 'system', subtype: 'stop_hook_summary', timestamp: iso(ms), hookCount: 2 }),
  JSON.stringify({ type: 'system', subtype: 'turn_duration', timestamp: iso(ms + 1), durationMs: 900 }),
  JSON.stringify({ type: 'last-prompt', lastPrompt: 'the last ask', sessionId: SESSION }),
  JSON.stringify({ type: 'cost-state', cost: { total: 0.5 } }),
  JSON.stringify({ type: 'mode', mode: 'normal' })
]

function terminal(patch: Partial<TerminalNodeData>): TerminalNodeData {
  return {
    kind: 'terminal',
    id: 't-kept',
    name: 'Agent',
    preset: 'Claude Code',
    command: 'claude',
    cwd: '/work/repo',
    orch: false,
    role: null,
    position: { x: 0, y: 0 },
    size: { width: 400, height: 300 },
    ...patch
  }
}

interface Reader {
  service: StreamService
  /** GET /turns, as mobile-api.ts asks for it. */
  turns: (named?: (record: TurnRecord) => boolean) => Promise<TurnRecord[]>
  /** How many times a transcript was asked for. */
  reads: () => number
  /** Waits for an answer being kept. */
  idle: () => Promise<void>
  keptFile: string
  /** The daemon started again: nothing in memory, the same directories. */
  restarted: () => Reader
}

interface Bed {
  file: string
  marksDir: string
  kept: Reader
  fresh: Reader
  write: (lines: readonly string[]) => void
  append: (lines: readonly string[]) => void
}

const made: string[] = []
const scratch = (name: string): string => {
  const dir = mkdtempSync(path.join(tmpdir(), name))
  made.push(dir)
  return dir
}

function bed(finality?: FinalityDeps): Bed {
  const base = scratch('kept-')
  const marksDir = scratch('kept-marks-')
  const cwd = '/work/repo'
  const dir = path.join(base, claudeProjectSlug(cwd))
  mkdirSync(dir, { recursive: true })
  const file = path.join(dir, `${SESSION}.jsonl`)
  const reader = (keep: boolean, stateDir = scratch('kept-state-')): Reader => {
    const store = new WorkspaceStore(scratch('kept-ws-'))
    const node = store.addNode(terminal({ cwd, claudeSessionId: SESSION })) as TerminalNodeData
    const traces = new TraceReader(store, { projectsDir: base })
    made.push(`${stateDir}-turns`)
    let reads = 0
    const service = createStreamService({
      nodeOf: () => node,
      documentOf: (target, kind) => {
        reads += 1
        return traces.documentOf(target, kind)
      },
      chainOptions: { projectsDir: base, lineageIds: () => [SESSION] },
      markOptions: { dir: marksDir },
      stateOptions: { dir: stateDir },
      chainCoalesceMs: 0,
      ...(finality ? { finality } : {}),
      keepTurns: keep
    })
    return {
      service,
      turns: async (named) => {
        const records = await streamTurnHistory({ stream: service, env: {} }, 't-kept', named)
        if (records === null) throw new Error('the stream did not answer')
        return records
      },
      reads: () => reads,
      idle: async () => service.keptTurns?.idle(),
      keptFile: path.join(`${stateDir}-turns`, 't-kept.jsonl'),
      restarted: () => reader(keep, stateDir)
    }
  }
  return {
    file,
    marksDir,
    kept: reader(true),
    fresh: reader(false),
    write: (lines) => writeFileSync(file, lines.map((one) => `${one}\n`).join('')),
    append: (lines) => appendFileSync(file, lines.map((one) => `${one}\n`).join(''))
  }
}

/** Both readers asked; their answers must be the same bytes. Gives the answer and what the keeping one read for it. */
async function same(b: Bed, named?: (record: TurnRecord) => boolean): Promise<{ records: TurnRecord[]; read: number }> {
  const before = b.kept.reads()
  const kept = await b.kept.turns(named)
  const read = b.kept.reads() - before
  await b.kept.idle()
  const fresh = await b.fresh.turns(named)
  expect(JSON.stringify(kept)).toBe(JSON.stringify(fresh))
  return { records: kept, read }
}

const twoTurns = (): string[] => [
  prompt('u1', 'first ask', 0),
  reply('one', 100, 'end_turn'),
  prompt('u2', 'second ask', 200),
  reply('two', 300, 'end_turn')
]

afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('the turns of an agent at rest', () => {
  it('are answered a second time without a read of its transcript', async () => {
    const b = bed()
    b.write(twoTurns())
    const first = await same(b)
    expect(first.read).toBeGreaterThan(0)
    expect(first.records.map((one) => one.reply)).toEqual(['one', 'two'])
    expect(existsSync(b.kept.keptFile)).toBe(true)

    const second = await same(b)
    expect(second.read).toBe(0)
    expect(second.records).toEqual(first.records)
  })

  it('stand through what Claude Code writes after its last message', async () => {
    const b = bed()
    b.write(twoTurns())
    await same(b)
    b.append(atRest(400))
    expect((await same(b)).read).toBe(0)
    b.append(atRest(500))
    expect((await same(b)).read).toBe(0)
  })

  it('are read again when a prompt is written, and then kept as they are now', async () => {
    const b = bed()
    b.write(twoTurns())
    await same(b)
    b.append([...atRest(400), prompt('u3', 'third ask', 600), reply('three', 700, 'end_turn')])
    const grown = await same(b)
    expect(grown.read).toBeGreaterThan(0)
    expect(grown.records.map((one) => one.prompt)).toEqual(['first ask', 'second ask', 'third ask'])
    expect((await same(b)).read).toBe(0)
  })

  it('carry a read and a title made since, in the order the route writes them', async () => {
    const b = bed()
    b.write(twoTurns())
    await same(b)
    writeMark('t-kept', { identity: 'u2', seenAt: 1_757_000_000_000, title: 'ran the suite', anchor: 12 }, { dir: b.marksDir })
    const marked = await same(b)
    expect(marked.read).toBe(0)
    expect(marked.records[1]).toMatchObject({ seenAt: 1_757_000_000_000, title: 'ran the suite', scrollLine: 12, final: true })
    expect(Object.keys(marked.records[1])).toEqual(['index', 'prompt', 'reply', 'uuid', 'startedAt', 'endedAt', 'title', 'seenAt', 'scrollLine', 'final'])
  })

  it('answer for a checkpoint asked for by name', async () => {
    const b = bed()
    b.write(twoTurns())
    await same(b)
    const named = await same(b, (record) => record.uuid === 'u1')
    expect(named.read).toBe(0)
    expect(named.records.map((one) => one.reply)).toEqual(['one'])
  })

  it('are the transcripts\' own answer at every step of a session', async () => {
    const b = bed()
    const steps: Array<() => void> = [
      () => b.write([prompt('u1', 'first ask', 0), reply('thinking', 100, null)]),
      () => b.append([reply('one', 200, 'end_turn')]),
      () => b.append(atRest(300)),
      () => b.append([prompt('u2', 'second ask', 400)]),
      () => b.append([JSON.stringify({ type: 'assistant', timestamp: iso(450), message: { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_1', name: 'Bash', input: { command: 'ls' } }], stop_reason: 'tool_use' } })]),
      () => b.append([JSON.stringify({ type: 'user', timestamp: iso(460), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: 'ok' }] } })]),
      () => b.append([reply('two', 500, 'end_turn'), ...atRest(510)]),
      () => writeMark('t-kept', { identity: 'u1', seenAt: 1_757_000_000_000 }, { dir: b.marksDir }),
      () => b.append([JSON.stringify({ type: 'system', subtype: 'compact_boundary', content: 'Conversation compacted', compactMetadata: { trigger: 'auto', preTokens: 9, postTokens: 3 } })]),
      () => b.append([prompt('u3', 'after the compaction', 600), reply('three', 700, 'end_turn')]),
      // A line still being written, then its end.
      () => appendFileSync(b.file, prompt('u4', 'fourth ask', 800).slice(0, 40)),
      () => appendFileSync(b.file, `${prompt('u4', 'fourth ask', 800).slice(40)}\n`),
      () => b.append([reply('four', 900, 'end_turn')]),
      // A rewind: the file is cut back to the third turn, and a new one follows.
      () => b.write([...twoTurns().slice(0, 2), prompt('u2', 'second ask', 400), reply('two', 500, 'end_turn')]),
      () => b.append([prompt('u5', 'another way', 1_000), reply('five', 1_100, 'end_turn')]),
      () => b.append(atRest(1_200))
    ]
    let unread = 0
    for (const step of steps) {
      step()
      await same(b)
      // Asked again with nothing done: the keeping one reads nothing where it kept.
      if ((await same(b)).read === 0) unread += 1
    }
    // Every step that left a finished turn and a whole last line.
    expect(unread).toBeGreaterThanOrEqual(8)
  })

  it('are answered without a read by a daemon started again', async () => {
    const b = bed()
    b.write([...twoTurns(), ...atRest(400)])
    await same(b)
    b.append(atRest(500))
    const again = b.kept.restarted()
    const records = await again.turns()
    expect(again.reads()).toBe(0)
    expect(JSON.stringify(records)).toBe(JSON.stringify(await b.fresh.turns()))
  })

  it('are read again when the transcript was cut back and written over to a longer one', async () => {
    const b = bed()
    b.write(twoTurns())
    await same(b)
    const size = statSync(b.file).size
    // The same length up to where it was kept, another answer in it, and only resting lines after:
    // every line written "since" keeps the records, and the records are not the ones kept.
    b.write([...twoTurns().slice(0, 3), reply('TWO', 300, 'end_turn')])
    expect(statSync(b.file).size).toBe(size)
    b.append(atRest(400))
    const again = b.kept.restarted()
    const records = await again.turns()
    expect(again.reads()).toBeGreaterThan(0)
    expect(records.map((one) => one.reply)).toEqual(['one', 'TWO'])
  })

  it('are read again past a megabyte of growth, whatever it holds', async () => {
    const b = bed()
    b.write(twoTurns())
    await same(b)
    const filler = JSON.stringify({ type: 'cost-state', pad: 'x'.repeat(4096) })
    b.append(Array.from({ length: Math.ceil(KEPT_GROWTH_MAX_BYTES / filler.length) + 1 }, () => filler))
    expect((await same(b)).read).toBeGreaterThan(0)
    // Kept again as it is now: the next ask reads nothing.
    expect((await same(b)).read).toBe(0)
  })

  /** What the reader counts of a line for its last block's span: the line and its newline. */
  const spanOf = (lines: readonly string[]): number => lines.reduce((sum, line) => sum + Buffer.byteLength(line) + 1, 0)

  it('say the last turn is over still once resting lines carry it past what the finality read opens whole', async () => {
    const lines = twoTurns()
    // The last exchange fits the window by ten bytes; what is written after it does not.
    const b = bed({ maxWindowBytes: FINALITY_SPAN_BACKOFF_BYTES + spanOf(lines.slice(2)) + 10 })
    b.write(lines)
    expect((await same(b)).records[1].final).toBe(true)
    b.append(atRest(400))
    const longer = await same(b)
    expect(longer.read).toBe(0)
    expect(longer.records[1].final).toBe(true)
  })

  it('count a longer transcript\'s last exchange as the reader does, to the byte', async () => {
    const lines = twoTurns()
    const rest = atRest(400)
    const after = spanOf(lines.slice(2)) + spanOf(rest)
    // The window is exactly the exchange with its resting lines: one byte less and its end alone is
    // read, here too short an end to hold the answer.
    for (const [spare, final, read] of [[0, true, 0], [-1, undefined, 1]] as const) {
      const b = bed({ maxWindowBytes: FINALITY_SPAN_BACKOFF_BYTES + after + spare, tailBytes: 64 })
      b.write(lines)
      await same(b)
      // An empty line between them is not a line to the reader, and adds nothing to the span.
      appendFileSync(b.file, `${rest.slice(0, 2).join('\n')}\n\n${rest.slice(2).join('\n')}\n`)
      const longer = await same(b)
      expect(longer.records[1].final).toBe(final)
      expect(Math.min(longer.read, 1)).toBe(read)
    }
  })

  it('cost forty agents at rest no read on the second round of asks', async () => {
    const beds = Array.from({ length: 40 }, () => {
      const b = bed()
      b.write([...twoTurns(), ...atRest(400)])
      return b
    })
    const round = async (): Promise<number> => {
      let read = 0
      for (const b of beds) read += (await same(b)).read
      return read
    }
    const first = await round()
    for (const b of beds) b.append(atRest(500))
    const second = await round()
    expect(first).toBeGreaterThanOrEqual(40)
    expect(second).toBe(0)
  })
})

describe('what is kept, and what is not', () => {
  const chainOf = (file: string, kind: TraceKind = 'claude'): StreamChain => ({ files: [{ sessionId: 's', file, kind }], missing: [] })

  /** No test of an unchanged transcript may ask whether its last turn is over. */
  const neverAsked = async (): Promise<boolean> => {
    throw new Error('the finality of an unchanged transcript was asked for')
  }

  const store = (dir: string, facts: KeptIndexFacts) =>
    createKeptTurns({ dir, stateFileOf: () => null, indexOf: async () => facts, finalOf: neverAsked, later: () => undefined })

  const record: TurnRecord = { index: 1, prompt: 'ask', reply: 'answer', uuid: 'u1', startedAt: 1, endedAt: 2, final: true }
  const answered = (patch: Partial<KeptAnswer> = {}): KeptAnswer => ({ total: 1, tail: null, tailFinal: true, records: [record], ...patch })

  /** A transcript and a store whose index has read it to its end. */
  function resting(lines: readonly string[], kind: TraceKind = 'claude', now: () => number = Date.now) {
    const dir = scratch('kept-unit-')
    const file = path.join(dir, 'session.jsonl')
    writeFileSync(file, lines.map((one) => `${one}\n`).join(''))
    /** Every time the last turn's end was asked for again, and what is answered. */
    const asked: Array<{ tail: KeptTail; span: number | undefined }> = []
    const end = { final: true }
    const kept = createKeptTurns({
      dir: path.join(dir, 'turns'),
      stateFileOf: () => null,
      indexOf: async () => ({ files: [file], cursor: { file, byteOffset: statSync(file).size }, total: 1 }),
      finalOf: async (tail, span) => {
        asked.push({ tail, span })
        return end.final
      },
      now,
      later: () => undefined
    })
    const chain = chainOf(file, kind)
    const keep = async (answer: KeptAnswer = answered()): Promise<boolean> => {
      const sight = await kept.sight('t1', chain)
      if (sight === null) throw new Error('no sight')
      return kept.keep('t1', sight, async () => chain, answer)
    }
    return { dir, file, kept, chain, keep, asked, end }
  }

  it('keeps a finished turn at once, and an open one only when its transcript has been quiet', async () => {
    let now = Date.now()
    const r = resting(twoTurns(), 'claude', () => now)
    expect(await r.keep(answered({ tailFinal: false }))).toBe(false)
    expect(await r.kept.standing('t1', r.chain)).toBeNull()
    now += KEPT_QUIET_MS + 1_000
    expect(await r.keep(answered({ tailFinal: false }))).toBe(true)
    expect(await r.kept.standing('t1', r.chain)).toEqual([record])
  })

  it('does not keep an answer whose transcript moved while it was read', async () => {
    const r = resting(twoTurns())
    const sight = await r.kept.sight('t1', r.chain)
    appendFileSync(r.file, `${prompt('u3', 'written meanwhile', 900)}\n`)
    expect(await r.kept.keep('t1', sight!, async () => r.chain, answered())).toBe(false)
  })

  it('does not keep one whose chain is another by the time it is read', async () => {
    const r = resting(twoTurns())
    const sight = await r.kept.sight('t1', r.chain)
    const other = path.join(r.dir, 'next.jsonl')
    writeFileSync(other, `${prompt('u9', 'a new session', 900)}\n`)
    const grown: StreamChain = { files: [...r.chain.files, { sessionId: 'n', file: other, kind: 'claude' }], missing: [] }
    expect(await r.kept.keep('t1', sight!, async () => grown, answered())).toBe(false)
    // The same transcript, placed in the chain by another rule: its records may be numbered differently.
    const placed: StreamChain = { files: [{ ...r.chain.files[0], declared: true }], missing: [] }
    expect(await r.kept.keep('t1', sight!, async () => placed, answered())).toBe(false)
    expect(await r.kept.keep('t1', sight!, async () => r.chain, answered())).toBe(true)
  })

  it('does not keep one whose transcript ends inside a line', async () => {
    const r = resting(twoTurns())
    appendFileSync(r.file, '{"type":"user","message":{"role":"user","content":"half')
    expect(await r.keep()).toBe(false)
  })

  it('does not keep one the index has not read to the end, or counts differently', async () => {
    const dir = scratch('kept-unit-')
    const file = path.join(dir, 'session.jsonl')
    writeFileSync(file, `${twoTurns().join('\n')}\n`)
    const chain = chainOf(file)
    const size = statSync(file).size
    for (const facts of [
      { files: [file], cursor: { file, byteOffset: size - 1 }, total: 1 },
      { files: [file], cursor: { file: path.join(dir, 'older.jsonl'), byteOffset: size }, total: 1 },
      { files: [file], cursor: { file, byteOffset: size }, total: 2 }
    ]) {
      const kept = store(path.join(dir, 'turns'), facts)
      const sight = await kept.sight('t1', chain)
      expect(await kept.keep('t1', sight!, async () => chain, answered())).toBe(false)
    }
  })

  it('stands through resting lines, and not through a line that says something', async () => {
    const r = resting(twoTurns())
    expect(await r.keep()).toBe(true)
    appendFileSync(r.file, `${atRest(400).join('\n')}\n`)
    expect(await r.kept.standing('t1', r.chain)).toEqual([record])
    appendFileSync(r.file, `${reply('more', 500, null)}\n`)
    expect(await r.kept.standing('t1', r.chain)).toBeNull()
  })

  it('asks again whether the last turn is over when its transcript grew, with the span it has now', async () => {
    const r = resting(twoTurns())
    const tail: KeptTail = { id: 'u2', file: r.file, kind: 'claude', final: false, span: 300 }
    expect(await r.keep(answered({ tail }))).toBe(true)
    // As it was: nothing is asked.
    expect(await r.kept.standing('t1', r.chain)).toEqual([record])
    expect(r.asked).toEqual([])
    const rest = atRest(400)
    // An empty line is not a line to the reader: it adds nothing to the span.
    appendFileSync(r.file, `${rest[0]}\n\n${rest.slice(1).join('\n')}\n`)
    const grown = rest.reduce((sum, line) => sum + Buffer.byteLength(line) + 1, 0)
    expect(await r.kept.standing('t1', r.chain)).toEqual([record])
    expect(r.asked).toEqual([{ tail, span: 300 + grown }])
    // Answered otherwise than it was kept: the transcripts are read.
    r.end.final = false
    expect(await r.kept.standing('t1', r.chain)).toBeNull()
  })

  it('stands for a turn kept open only while it is still said to be open', async () => {
    const later = Date.now() + KEPT_QUIET_MS + 1_000
    const r = resting(twoTurns(), 'claude', () => later)
    const tail: KeptTail = { id: 'u2', file: r.file, kind: 'claude', final: false, span: null }
    expect(await r.keep(answered({ tail, tailFinal: false }))).toBe(true)
    appendFileSync(r.file, `${atRest(400).join('\n')}\n`)
    r.end.final = false
    expect(await r.kept.standing('t1', r.chain)).toEqual([record])
    // No span was named when it was kept: the fixed window is asked for, as the stream asks.
    expect(r.asked).toEqual([{ tail, span: undefined }])
    r.end.final = true
    expect(await r.kept.standing('t1', r.chain)).toBeNull()
  })

  it('adds to the span only what the last block\'s own transcript gained', async () => {
    const dir = scratch('kept-unit-')
    const older = path.join(dir, 'older.jsonl')
    const newest = path.join(dir, 'newest.jsonl')
    writeFileSync(older, `${twoTurns().join('\n')}\n`)
    writeFileSync(newest, `${prompt('u3', 'third ask', 600)}\n${reply('three', 700, 'end_turn')}\n`)
    const asked: Array<number | undefined> = []
    const kept = createKeptTurns({
      dir: path.join(dir, 'turns'),
      stateFileOf: () => null,
      indexOf: async () => ({ files: [older, newest], cursor: { file: newest, byteOffset: statSync(newest).size }, total: 1 }),
      finalOf: async (_tail, span) => {
        asked.push(span)
        return true
      },
      later: () => undefined
    })
    const chain: StreamChain = { files: [{ sessionId: 'a', file: older, kind: 'claude' }, { sessionId: 'b', file: newest, kind: 'claude' }], missing: [] }
    const tail: KeptTail = { id: 'u3', file: newest, kind: 'claude', final: false, span: 200 }
    expect(await kept.keep('t1', (await kept.sight('t1', chain))!, async () => chain, answered({ tail }))).toBe(true)
    const line = JSON.stringify({ type: 'cost-state', cost: { total: 1 } })
    appendFileSync(older, `${line}\n`)
    expect(await kept.standing('t1', chain)).toEqual([record])
    appendFileSync(newest, `${line}\n${line}\n`)
    expect(await kept.standing('t1', chain)).toEqual([record])
    expect(asked).toEqual([200, 200 + 2 * (Buffer.byteLength(line) + 1)])
  })

  it('does not stand while a line is being written, nor through one that cannot be read', async () => {
    const r = resting(twoTurns())
    expect(await r.keep()).toBe(true)
    appendFileSync(r.file, '{"type":"cost-state"')
    expect(await r.kept.standing('t1', r.chain)).toBeNull()
    appendFileSync(r.file, ',"cost":{}}\n')
    expect(await r.kept.standing('t1', r.chain)).toEqual([record])
    appendFileSync(r.file, 'not a record\n')
    expect(await r.kept.standing('t1', r.chain)).toBeNull()
  })

  it('does not stand when the transcript is shorter, or the same length at another time', async () => {
    const r = resting(twoTurns())
    expect(await r.keep()).toBe(true)
    const size = statSync(r.file).size
    const later = new Date(Date.now() + 5_000)
    utimesSync(r.file, later, later)
    expect(await r.kept.standing('t1', r.chain)).toBeNull()
    truncateSync(r.file, size - 10)
    expect(await r.kept.standing('t1', r.chain)).toBeNull()
  })

  it('keeps nothing of another harness, alone or beside Claude\'s transcripts', async () => {
    // A Codex rollout can carry on from a file no chain lists: its turns are read every time.
    for (const kind of ['codex', 'pi'] as const) {
      const r = resting(twoTurns(), kind)
      expect(await r.kept.sight('t1', r.chain)).toBeNull()
    }
    const r = resting(twoTurns())
    expect(await r.keep()).toBe(true)
    const [claude] = r.chain.files
    const mixed: StreamChain = { files: [claude, { sessionId: 'c', file: r.file, kind: 'codex' }], missing: [] }
    expect(await r.kept.sight('t1', mixed)).toBeNull()
    expect(await r.kept.standing('t1', mixed)).toBeNull()
    expect(await r.kept.standing('t1', r.chain)).toEqual([record])
  })

  it('does not stand when the chain is another: a member more, another parser, another placing', async () => {
    const r = resting(twoTurns())
    expect(await r.keep()).toBe(true)
    const [member] = r.chain.files
    expect(await r.kept.standing('t1', { files: [member, { ...member, file: `${member.file}.next` }], missing: [] })).toBeNull()
    expect(await r.kept.standing('t1', { files: [{ ...member, kind: 'codex' }], missing: [] })).toBeNull()
    expect(await r.kept.standing('t1', { files: [{ ...member, declared: true }], missing: [] })).toBeNull()
    expect(await r.kept.standing('t1', { files: [member], missing: [{ sessionId: 'gone', file: '/gone.jsonl', reason: 'no-transcript' }] })).toBeNull()
    expect(await r.kept.standing('t1', r.chain)).toEqual([record])
  })

  it('does not stand when a transcript the index names beyond the chain comes or goes, or the index is rewritten', async () => {
    const dir = scratch('kept-unit-')
    const file = path.join(dir, 'session.jsonl')
    const rotated = path.join(dir, 'rotated.jsonl')
    const state = path.join(dir, 'state.json')
    writeFileSync(file, `${twoTurns().join('\n')}\n`)
    writeFileSync(state, '{"index":[]}')
    const kept = createKeptTurns({
      dir: path.join(dir, 'turns'),
      stateFileOf: () => state,
      indexOf: async () => ({ files: [rotated, file], cursor: { file, byteOffset: statSync(file).size }, total: 1 }),
      finalOf: neverAsked,
      later: () => undefined
    })
    const chain = chainOf(file)
    const keep = async (): Promise<boolean> => kept.keep('t1', (await kept.sight('t1', chain))!, async () => chain, answered())
    expect(await keep()).toBe(true)
    expect(await kept.standing('t1', chain)).toEqual([record])
    writeFileSync(rotated, `${prompt('u0', 'it is back', 0)}\n`)
    expect(await kept.standing('t1', chain)).toBeNull()
    expect(await keep()).toBe(true)
    expect(await kept.standing('t1', chain)).toEqual([record])
    writeFileSync(state, '{"index":[],"rolledBack":[1]}')
    expect(await kept.standing('t1', chain)).toBeNull()
  })

  it('keeps nothing for an id that cannot name a file, and reads nothing of a file it did not write', async () => {
    const r = resting(twoTurns())
    expect(await r.kept.sight('card/subagents/agent-1', r.chain)).toBeNull()
    expect(keptTurnsFileFor('../up', '/kept')).toBeNull()
    expect(await r.keep()).toBe(true)
    const file = keptTurnsFileFor('t1', path.join(r.dir, 'turns'))!
    // Two lines: what the records were read from, and the records.
    const [first, second] = readFileSync(file, 'utf8').split('\n')
    const written = JSON.parse(first) as { version: number; tail: unknown; tailFinal: unknown }
    const put = (from: unknown, records = second): void => writeFileSync(file, `${JSON.stringify(from)}\n${records}`)
    // Another version; without what the finality question needs, or with half of it; records that are no list.
    const { tail: _tail, ...tailless } = written
    for (const broken of [{ ...written, version: written.version + 1 }, tailless, { ...written, tail: { id: 'u2' } }, { ...written, tailFinal: 'yes' }]) {
      put(broken)
      expect(await r.kept.standing('t1', r.chain)).toBeNull()
    }
    for (const records of ['{"index":1}', '[{"index":1}', '']) {
      put(written, records)
      expect(await r.kept.standing('t1', r.chain)).toBeNull()
    }
    put(written)
    expect(await r.kept.standing('t1', r.chain)).toEqual([record])
    // Cut short, and one line only.
    writeFileSync(file, '{"version":')
    expect(await r.kept.standing('t1', r.chain)).toBeNull()
    writeFileSync(file, JSON.stringify(written))
    expect(await r.kept.standing('t1', r.chain)).toBeNull()
  })

  it('reads nothing that other parsers kept', async () => {
    const dir = scratch('kept-unit-')
    const file = path.join(dir, 'session.jsonl')
    writeFileSync(file, `${twoTurns().join('\n')}\n`)
    const chain = chainOf(file)
    const built = (parsers: string) =>
      createKeptTurns({
        dir: path.join(dir, 'turns'),
        stateFileOf: () => null,
        indexOf: async () => ({ files: [file], cursor: { file, byteOffset: statSync(file).size }, total: 1 }),
        finalOf: neverAsked,
        parsers,
        later: () => undefined
      })
    const before = built('the parsers of one build')
    expect(await before.keep('t1', (await before.sight('t1', chain))!, async () => chain, answered())).toBe(true)
    expect(await before.standing('t1', chain)).toEqual([record])
    const after = built('the parsers of the next')
    expect(await after.standing('t1', chain)).toBeNull()
    // Read again and kept by the new ones: the old build no longer reads it either.
    expect(await after.keep('t1', (await after.sight('t1', chain))!, async () => chain, answered())).toBe(true)
    expect(await after.standing('t1', chain)).toEqual([record])
    expect(await before.standing('t1', chain)).toBeNull()
  })

  it('is written whole: no half file is left beside it', async () => {
    const r = resting(twoTurns())
    expect(await r.keep()).toBe(true)
    expect(readdirSync(path.join(r.dir, 'turns'))).toEqual(['t1.jsonl'])
    // Windows keeps no such mode; its files answer to the account's own access list.
    if (process.platform !== 'win32') expect(statSync(path.join(r.dir, 'turns', 't1.jsonl')).mode & 0o777).toBe(0o600)
  })

  it('removes what nobody rewrote for thirty days, and what a cut write left', async () => {
    const dir = scratch('kept-sweep-')
    const old = new Date(Date.now() - KEPT_MAX_AGE_MS - 60_000)
    for (const name of ['old.jsonl', 'old.1.2.tmp', 'new.jsonl', 'note.txt']) writeFileSync(path.join(dir, name), '{}')
    for (const name of ['old.jsonl', 'old.1.2.tmp', 'note.txt']) utimesSync(path.join(dir, name), old, old)
    expect(await sweepKeptTurns(dir, Date.now())).toBe(2)
    expect(readdirSync(dir).sort()).toEqual(['new.jsonl', 'note.txt'])
    expect(await sweepKeptTurns(path.join(dir, 'nowhere'), Date.now())).toBe(0)
  })

  it('is turned off by COOKREW_KEPT_TURNS=0, and by nothing else', () => {
    expect(keptTurnsEnabled({})).toBe(true)
    expect(keptTurnsEnabled({ COOKREW_KEPT_TURNS: '1' })).toBe(true)
    expect(keptTurnsEnabled({ COOKREW_KEPT_TURNS: 'offf' })).toBe(true)
    for (const word of ['0', 'off', 'false', 'no', ' OFF ']) expect(keptTurnsEnabled({ COOKREW_KEPT_TURNS: word })).toBe(false)
  })
})
