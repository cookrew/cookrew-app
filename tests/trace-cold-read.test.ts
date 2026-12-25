// A FIRST READ OF A TRANSCRIPT IS PARSED AS IT IS READ (perf, 2026-12-25).
//
// trace.ts read a session file a chunk at a time and then fed its parser every
// line in one piece: one hold of the main thread for the whole file (0.8 s in
// that day's profile of the live daemon, 1.5 s for a 142 MB transcript), with
// every line alive as a string until it ended. Each chunk's lines are fed as
// they are read now. Three claims:
//
//   1. The document is the one a whole-file parse gives: blocks, markers and
//      the last block's span, wherever the chunks cut the file.
//   2. The parse is spread over the reads: no turn of the loop parses more
//      than a few chunks' lines.
//   3. An append is still parsed in one piece: its parser is the cached one,
//      and nobody may see half of what was appended.
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import { WorkspaceStore } from '../src/main/store'
import { tailBlockSpan, TraceReader } from '../src/main/trace'
import { parseClaudeTraceDocument } from '../src/shared/trace-blocks'

const roots: string[] = []
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true })
})
afterEach(() => {
  vi.restoreAllMocks()
})

const CHUNK = 256 * 1024
const T0 = Date.parse('2026-12-25T10:00:00.000Z')
const iso = (ms: number): string => new Date(ms).toISOString()

function seeded(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state / 0x100000000
  }
}

/** A session of `exchanges` asks, with tool calls whose outputs make it megabytes long. */
function session(random: () => number, exchanges: number, open: boolean): string[] {
  const lines: string[] = [JSON.stringify({ type: 'mode', sessionId: 's' })]
  let at = T0
  let parent: string | undefined
  const pad = (max: number): string => 'out 你好 '.repeat(Math.floor(random() * max))
  for (let n = 0; n < exchanges; n += 1) {
    lines.push(
      JSON.stringify({ type: 'user', uuid: `u${n}`, ...(parent ? { parentUuid: parent } : {}), timestamp: iso((at += 1000)), message: { role: 'user', content: `ask ${n}` } })
    )
    for (let call = Math.floor(random() * 4); call > 0; call -= 1) {
      const id = `tu${n}-${call}`
      lines.push(
        JSON.stringify({
          type: 'assistant',
          uuid: `a${n}-${call}`,
          timestamp: iso((at += 1000)),
          message: { role: 'assistant', content: [{ type: 'text', text: `calling ${id}` }, { type: 'tool_use', id, name: 'Bash', input: { command: `run ${id}` } }], stop_reason: 'tool_use' }
        })
      )
      lines.push(
        JSON.stringify({ type: 'user', timestamp: iso((at += 1000)), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: pad(3000) }] } })
      )
    }
    if (random() < 0.1) lines.push('not json at all')
    if (open && n === exchanges - 1) break
    parent = `r${n}`
    lines.push(
      JSON.stringify({ type: 'assistant', uuid: parent, timestamp: iso((at += 1000)), message: { role: 'assistant', content: [{ type: 'text', text: `done ${n} ${pad(40)}` }], stop_reason: 'end_turn' } })
    )
    if (random() < 0.08) {
      lines.push(JSON.stringify({ type: 'system', subtype: 'compact_boundary', content: 'Conversation compacted', compactMetadata: { trigger: 'auto', preTokens: 1000, postTokens: 100 } }))
    }
  }
  return lines
}

function bed(text: string): { file: string; reader: TraceReader } {
  const root = mkdtempSync(path.join(tmpdir(), 'cold-read-'))
  roots.push(root)
  const file = path.join(root, 'claude.jsonl')
  writeFileSync(file, text)
  const store = new WorkspaceStore(mkdtempSync(path.join(root, 'ws-')))
  return { file, reader: new TraceReader(store, { projectsDir: root }) }
}

/** Every JSON.parse made while `run` runs, as the turn of the loop it was made in. */
async function parseTurns<T>(run: () => Promise<T>): Promise<{ value: T; turns: number[] }> {
  const turns: number[] = []
  let turn = 0
  let counting = true
  const next = (): void => {
    turn += 1
    if (counting) setImmediate(next)
  }
  setImmediate(next)
  const parse = JSON.parse
  vi.spyOn(JSON, 'parse').mockImplementation((...args: Parameters<typeof JSON.parse>) => {
    turns.push(turn)
    return parse(...args) as unknown
  })
  try {
    return { value: await run(), turns }
  } finally {
    counting = false
    vi.restoreAllMocks()
  }
}

/** The most parses made in one turn of the loop. */
const mostInOneTurn = (turns: readonly number[]): number => {
  const counts = new Map<number, number>()
  for (const turn of turns) counts.set(turn, (counts.get(turn) ?? 0) + 1)
  return Math.max(0, ...counts.values())
}

describe('a first read of a transcript', () => {
  it('gives the document a whole-file parse gives, wherever the chunks cut it', async () => {
    const random = seeded(1225)
    let chunks = 0
    for (let round = 0; round < 10; round += 1) {
      const open = random() < 0.5
      const lines = session(random, 30 + Math.floor(random() * 60), open)
      // Blank lines are passed over; a last line may still be being written.
      const blank = random() < 0.5 ? '\n\n' : '\n'
      const tail = random() < 0.4 ? '{"type":"assistant","uuid":"half' : ''
      const text = lines.join(blank) + '\n' + tail
      const { file, reader } = bed(text)
      const read = await reader.documentOf(file, 'claude')
      const whole = parseClaudeTraceDocument(lines)
      expect(read.blocks, `round ${round}`).toEqual(whole.blocks)
      expect(read.markers, `round ${round}`).toEqual(whole.markers)
      expect(read.bytesRead, `round ${round}`).toBe(Buffer.byteLength(text))
      expect(read.tailBlockBytes, `round ${round}`).toBe(tailBlockSpan(lines, whole.blockLines, Buffer.byteLength(tail)))
      chunks += Math.ceil(Buffer.byteLength(text) / CHUNK)
    }
    // The rounds must have cut their files in many places, or they proved nothing.
    expect(chunks).toBeGreaterThan(40)
  }, 120_000)

  it('is parsed over the reads: no turn of the loop parses more than a few chunks of it', async () => {
    const lines = session(seeded(7), 220, true)
    const text = `${lines.join('\n')}\n`
    const chunks = Math.ceil(Buffer.byteLength(text) / CHUNK)
    expect(chunks).toBeGreaterThan(12)
    const { file, reader } = bed(text)
    const { value, turns } = await parseTurns(() => reader.documentOf(file, 'claude'))
    expect(value.blocks).toEqual(parseClaudeTraceDocument(lines).blocks)
    // One parse a line, as before.
    expect(turns.length).toBe(lines.length)
    // In one piece every line would be parsed in one turn. Read as they come, a turn holds the
    // lines of a chunk; a quarter of the file is far above that and far below all of it.
    expect(mostInOneTurn(turns)).toBeLessThan(lines.length / 4)
    expect(new Set(turns).size).toBeGreaterThan(chunks / 2)
  }, 60_000)

  it('an append is parsed in one piece, however long: nobody sees half of it', async () => {
    const first = session(seeded(3), 12, false)
    const { file, reader } = bed(`${first.join('\n')}\n`)
    await reader.documentOf(file, 'claude')
    const more = session(seeded(4), 60, false).slice(1)
    const appended = `${more.join('\n')}\n`
    expect(Buffer.byteLength(appended)).toBeGreaterThan(4 * CHUNK)
    appendFileSync(file, appended)
    const { value, turns } = await parseTurns(() => reader.documentOf(file, 'claude'))
    expect(turns.length).toBe(more.length)
    expect(mostInOneTurn(turns)).toBe(more.length)
    expect(value.blocks).toEqual(parseClaudeTraceDocument([...first, ...more]).blocks)
  }, 60_000)

  it('a file read again from its start after it shrank is the document of what remains', async () => {
    const lines = session(seeded(5), 80, false)
    const { file, reader } = bed(`${lines.join('\n')}\n`)
    await reader.documentOf(file, 'claude')
    const kept = lines.slice(0, Math.floor(lines.length / 2))
    writeFileSync(file, `${kept.join('\n')}\n`)
    const read = await reader.documentOf(file, 'claude')
    const whole = parseClaudeTraceDocument(kept)
    expect(read.blocks).toEqual(whole.blocks)
    expect(read.tailBlockBytes).toBe(tailBlockSpan(kept, whole.blockLines, 0))
  }, 60_000)
})
