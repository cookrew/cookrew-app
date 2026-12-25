// A DAEMON THAT STARTS GOES ON FROM WHAT THE ONE BEFORE MADE OF A TRANSCRIPT
// (main/kept-documents.ts, main/trace.ts).
//
// The claim is a differential one, and it is held the only way it can be: a
// reader that reads a transcript from its first line, and a reader that starts
// with the document another reader kept, are asked for the same file and must
// answer the same bytes: the blocks, the compactions, how far the file was
// read and how many bytes its last block spans (the finality read's window).
// At every line of a session, with half a line at the cut, and from places
// drawn at random.
//
// What it saves is counted, not timed: the lines a daemon parses are the ones
// written since the document was kept, and no machine is fast enough to fake
// a JSON.parse that was not made.

import { appendFileSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, truncateSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  DOCUMENT_EDGE_BYTES,
  KEPT_DOCUMENTS_VERSION,
  KEPT_DOCUMENT_GROWTH_BYTES,
  KEPT_DOCUMENT_MAX_AGE_MS,
  createKeptDocuments,
  edgeAfter,
  keptDocumentFileFor,
  keptDocumentsEnabled,
  sweepKeptDocuments,
  type KeptDocumentsStore
} from '../src/main/kept-documents'
import { WorkspaceStore } from '../src/main/store'
import { TraceReader, type TraceKind } from '../src/main/trace'
import { createClaudeTraceAccumulator } from '../src/shared/trace-blocks'

const T0 = Date.parse('2026-12-25T09:00:00.000Z')
let clock = 0
const at = (): string => new Date(T0 + (clock += 1_000)).toISOString()
const line = (record: Record<string, unknown>): string => JSON.stringify({ timestamp: at(), ...record })

let ids = 0
const prompt = (text: string, parentUuid?: string): string =>
  line({ type: 'user', uuid: `u${(ids += 1)}`, ...(parentUuid !== undefined ? { parentUuid } : {}), message: { role: 'user', content: text } })
const said = (text: string, stop: string | null): string =>
  line({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }], stop_reason: stop } })
const tool = (...toolIds: string[]): string =>
  line({
    type: 'assistant',
    message: { role: 'assistant', content: toolIds.map((id) => ({ type: 'tool_use', id, name: 'Bash', input: { command: `run ${id}` } })), stop_reason: 'tool_use' }
  })
const result = (id: string, content = 'ok'): string =>
  line({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content }] } })
const command = (name: string, args = ''): string =>
  line({ type: 'user', message: { role: 'user', content: `<command-name>/${name}</command-name>\n<command-message>${name}</command-message>\n<command-args>${args}</command-args>` } })
const printed = (text: string): string =>
  line({ type: 'user', message: { role: 'user', content: `<local-command-stdout>${text}</local-command-stdout>` } })
const queued = (operation: string, content?: string): string =>
  line({ type: 'queue-operation', operation, ...(content !== undefined ? { content } : {}) })
const compacted = (): string =>
  line({ type: 'system', subtype: 'compact_boundary', content: 'Conversation compacted', compactMetadata: { trigger: 'auto', preTokens: 9, postTokens: 3 } })
const atRest = (): string => line({ type: 'system', subtype: 'turn_duration', durationMs: 61_234 })

/** A session whose lines leave something waiting at most cuts; '' is an empty line of the file. */
function session(): string[] {
  return [
    command('model', 'opus'),
    printed('Set model to opus'),
    prompt('first ask'),
    tool('toolu_1', 'toolu_2'),
    queued('enqueue', 'while you work'),
    result('toolu_1', 'a listing — with words outside Latin-1: 百倍'),
    '',
    result('toolu_2'),
    said('one', 'end_turn'),
    atRest(),
    prompt('second ask', 'p-edit'),
    prompt('second ask, said better', 'p-edit'),
    tool('toolu_3'),
    compacted(),
    'not a record at all',
    result('toolu_3'),
    said('two', 'end_turn'),
    command('goal', 'ship it'),
    printed('Goal set: ship it'),
    tool('toolu_4'),
    '',
    '',
    said('still at it', null)
  ]
}

const roots: string[] = []
afterEach(() => {
  vi.restoreAllMocks()
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

interface Daemon {
  reader: TraceReader
  kept: KeptDocumentsStore
}

interface Bed {
  file: string
  dir: string
  /** A reader that starts with nothing but what is kept on disk: a daemon just started. */
  daemon(options?: { growthBytes?: number; parsers?: string }): Daemon
  /** A reader that keeps nothing and is given nothing: every file from its first line. */
  plain(): TraceReader
}

function bed(text = ''): Bed {
  const root = mkdtempSync(path.join(tmpdir(), 'kept-documents-'))
  roots.push(root)
  const file = path.join(root, 'session.jsonl')
  writeFileSync(file, text)
  const dir = path.join(root, 'stream-docs')
  const workspaces = (): WorkspaceStore => new WorkspaceStore(mkdtempSync(path.join(root, 'ws-')))
  return {
    file,
    dir,
    daemon: ({ growthBytes = 1, parsers = 'parsers-1' } = {}) => {
      const kept = createKeptDocuments({ dir, parsers, growthBytes, later: () => undefined })
      return { reader: new TraceReader(workspaces(), { keptDocuments: kept }), kept }
    },
    plain: () => new TraceReader(workspaces(), {})
  }
}

const textOf = (lines: readonly string[]): string => lines.map((one) => `${one}\n`).join('')

/** Everything a reader says of a file, as text. */
const sayOf = async (reader: TraceReader, file: string, kind: TraceKind = 'claude'): Promise<string> => JSON.stringify(await reader.documentOf(file, kind))

/** One daemon reads the file as it is and keeps its document. */
async function readAndKeep(on: Bed, options?: { growthBytes?: number; parsers?: string }): Promise<Daemon> {
  const daemon = on.daemon(options)
  await daemon.reader.documentOf(on.file)
  await daemon.kept.idle()
  return daemon
}

/** The first line of a kept file. */
const headOf = (on: Bed, file = on.file): Record<string, unknown> =>
  JSON.parse(readFileSync(keptDocumentFileFor(file, on.dir), 'utf8').split('\n')[0]) as Record<string, unknown>

/** How many times JSON.parse is called while `run` runs. */
async function parsesIn(run: () => Promise<unknown>): Promise<number> {
  const spy = vi.spyOn(JSON, 'parse')
  try {
    await run()
    return spy.mock.calls.length
  } finally {
    spy.mockRestore()
  }
}

function seeded(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state / 0x1_0000_0000
  }
}

describe('a daemon that starts', () => {
  it('goes on from the document the one before kept, and reads no line of the transcript again', async () => {
    const lines = session()
    const on = bed(textOf(lines))
    const first = await readAndKeep(on)
    expect(first.reader.memoStats()).toMatchObject({ wholeReads: 1, keptLoads: 0, keptWrites: 1 })

    const second = on.daemon()
    // The kept file's two lines are parsed, and nothing else.
    expect(await parsesIn(() => second.reader.documentOf(on.file))).toBe(2)
    expect(second.reader.memoStats()).toMatchObject({ wholeReads: 0, wholeReadBytes: 0, keptLoads: 1, keptLoadBytes: statSync(on.file).size })
    expect(await sayOf(second.reader, on.file)).toBe(await sayOf(on.plain(), on.file))
  })

  it('parses the lines written since the document was kept, and only those', async () => {
    const lines = session()
    const on = bed(textOf(lines.slice(0, 9)))
    await readAndKeep(on)
    appendFileSync(on.file, textOf(lines.slice(9)))
    const written = lines.slice(9).filter((one) => one.length > 0).length

    const second = on.daemon()
    expect(await parsesIn(() => second.reader.documentOf(on.file))).toBe(2 + written)
    expect(second.reader.memoStats()).toMatchObject({ wholeReads: 0, keptLoads: 1, keptLoadBytes: Buffer.byteLength(textOf(lines.slice(0, 9))) })
    expect(await sayOf(second.reader, on.file)).toBe(await sayOf(on.plain(), on.file))
  })

  it('says what a reader from the first line says, whichever line the document was kept at', async () => {
    const lines = session()
    for (let cut = 1; cut <= lines.length; cut += 1) {
      const on = bed(textOf(lines.slice(0, cut)))
      await readAndKeep(on)
      // Started with nothing written since: the document alone.
      const still = on.daemon()
      expect(await sayOf(still.reader, on.file), `kept at line ${cut}, nothing since`).toBe(await sayOf(on.plain(), on.file))
      // Started after the rest was written.
      appendFileSync(on.file, textOf(lines.slice(cut)))
      const second = on.daemon()
      expect(await sayOf(second.reader, on.file), `kept at line ${cut}`).toBe(await sayOf(on.plain(), on.file))
      expect(second.reader.memoStats(), `kept at line ${cut}`).toMatchObject({ wholeReads: 0, keptLoads: 1 })
    }
  })

  it('says the same with half a line written where the document was kept', async () => {
    const lines = session().filter((one) => one.length > 0)
    for (let cut = 1; cut < lines.length; cut += 1) {
      const half = Math.ceil(lines[cut].length / 2)
      const on = bed(textOf(lines.slice(0, cut)) + lines[cut].slice(0, half))
      await readAndKeep(on)
      // The document reaches the last whole line, not the half one.
      expect(headOf(on).bytes, `half of line ${cut}`).toBe(Buffer.byteLength(textOf(lines.slice(0, cut))))
      // Started while the line is still half written.
      const still = on.daemon()
      expect(await sayOf(still.reader, on.file), `half of line ${cut}, nothing since`).toBe(await sayOf(on.plain(), on.file))
      // The same daemon, once the line is whole and more follows: read on from what it holds.
      appendFileSync(on.file, lines[cut].slice(half) + '\n' + textOf(lines.slice(cut + 1)))
      expect(await sayOf(still.reader, on.file), `half of line ${cut}, then the rest`).toBe(await sayOf(on.plain(), on.file))
      // And a daemon started after that: from the document kept as the half line became whole.
      await still.kept.idle()
      const second = on.daemon()
      expect(await sayOf(second.reader, on.file), `half of line ${cut}, started after`).toBe(await sayOf(on.plain(), on.file))
      expect(second.reader.memoStats(), `half of line ${cut}, started after`).toMatchObject({ wholeReads: 0, keptLoads: 1, keptLoadBytes: statSync(on.file).size })
    }
  })

  it('says the same at places drawn at random, daemon after daemon', async () => {
    const next = seeded(20261225)
    const pool = session()
    for (let round = 0; round < 40; round += 1) {
      const lines = Array.from({ length: 6 + Math.floor(next() * 30) }, () => pool[Math.floor(next() * pool.length)])
      const on = bed()
      let written = 0
      // Several daemons in a row, each started after a few more lines.
      while (written < lines.length) {
        const more = 1 + Math.floor(next() * 8)
        appendFileSync(on.file, textOf(lines.slice(written, written + more)))
        written += more
        const daemon = await readAndKeep(on)
        expect(await sayOf(daemon.reader, on.file), `round ${round}, ${written} lines`).toBe(await sayOf(on.plain(), on.file))
      }
    }
  })

  it('reads on from the document after its own memory let the transcript go', async () => {
    const lines = session()
    const on = bed(textOf(lines))
    const other = path.join(path.dirname(on.file), 'other.jsonl')
    writeFileSync(other, textOf([prompt('another session'), said('yes', 'end_turn')]))
    const kept = createKeptDocuments({ dir: on.dir, parsers: 'parsers-1', growthBytes: 1, later: () => undefined })
    // A memory that holds one transcript: asking for the second lets the first go.
    const reader = new TraceReader(new WorkspaceStore(mkdtempSync(path.join(path.dirname(on.file), 'ws-'))), {
      keptDocuments: kept,
      blockMemo: { maxCount: 1, keepNewest: 1, minResidencyMs: 0 }
    })
    await reader.documentOf(on.file)
    await reader.documentOf(other)
    await kept.idle()
    expect(reader.memoStats()).toMatchObject({ files: 1, wholeReads: 2, evictions: 1 })
    expect(await sayOf(reader, on.file)).toBe(await sayOf(on.plain(), on.file))
    // Asked for again: from its document, not from its first line.
    expect(reader.memoStats()).toMatchObject({ wholeReads: 2, rereads: 0, keptLoads: 1 })
  })
})

describe('a kept document that no longer stands', () => {
  /** A transcript whose document was kept, then changed by `change`; says how the next daemon read it. */
  async function after(change: (on: Bed, lines: string[]) => void): Promise<{ stats: ReturnType<TraceReader['memoStats']>; same: boolean }> {
    const lines = session()
    const on = bed(textOf(lines))
    await readAndKeep(on)
    change(on, lines)
    const second = on.daemon()
    const said = await sayOf(second.reader, on.file)
    return { stats: second.reader.memoStats(), same: said === (await sayOf(on.plain(), on.file)) }
  }

  it('is not used for a transcript cut back and written over to the same length or longer', async () => {
    const { stats, same } = await after((on, lines) => {
      const size = statSync(on.file).size
      truncateSync(on.file, Buffer.byteLength(textOf(lines.slice(0, 5))))
      // Other words where the old ones were, to the byte the document reaches and beyond.
      let grown = ''
      while (Buffer.byteLength(textOf(lines.slice(0, 5)) + grown) <= size) grown += `${said('other words than before', null)}\n`
      appendFileSync(on.file, grown)
    })
    expect(stats).toMatchObject({ wholeReads: 1, keptLoads: 0 })
    expect(same).toBe(true)
  })

  it('is not used for a transcript shorter than it reaches', async () => {
    const { stats, same } = await after((on, lines) => truncateSync(on.file, Buffer.byteLength(textOf(lines.slice(0, 5)))))
    expect(stats).toMatchObject({ wholeReads: 1, keptLoads: 0 })
    expect(same).toBe(true)
  })

  it('is not used once the last byte it was read up to is another', async () => {
    // Every byte before it the same, and the line it ended on now goes on: cut by one byte and written on.
    const { stats, same } = await after((on) => {
      truncateSync(on.file, statSync(on.file).size - 1)
      appendFileSync(on.file, ' \n')
    })
    expect(stats).toMatchObject({ wholeReads: 1, keptLoads: 0 })
    expect(same).toBe(true)
  })

  it('stands for a transcript that only grew, however much', async () => {
    const { stats, same } = await after((on) => appendFileSync(on.file, textOf(Array.from({ length: 400 }, (_, n) => said(`more ${n}`, null)))))
    expect(stats).toMatchObject({ wholeReads: 0, keptLoads: 1 })
    expect(same).toBe(true)
  })

  it('is not read when other parsers kept it, and is kept again by these', async () => {
    const lines = session()
    const on = bed(textOf(lines))
    await readAndKeep(on, { parsers: 'parsers-1' })
    const second = await readAndKeep(on, { parsers: 'parsers-2' })
    expect(second.reader.memoStats()).toMatchObject({ wholeReads: 1, keptLoads: 0, keptWrites: 1 })
    expect(headOf(on).parsers).toBe('parsers-2')
    const third = on.daemon({ parsers: 'parsers-2' })
    await third.reader.documentOf(on.file)
    expect(third.reader.memoStats()).toMatchObject({ wholeReads: 0, keptLoads: 1 })
  })

  it('is not read when the file is not what these wrote', async () => {
    const lines = session()
    const on = bed(textOf(lines))
    await readAndKeep(on)
    const file = keptDocumentFileFor(on.file, on.dir)
    const [head, body] = readFileSync(file, 'utf8').split('\n')
    const withHead = (change: (head: Record<string, unknown>) => void): string => {
      const next = JSON.parse(head) as Record<string, unknown>
      change(next)
      return `${JSON.stringify(next)}\n${body}`
    }
    const withState = (change: (state: Record<string, unknown>) => void): string => {
      const next = JSON.parse(body) as Record<string, unknown>
      change(next)
      return `${head}\n${JSON.stringify(next)}`
    }
    const size = statSync(on.file).size
    const broken: [string, string][] = [
      ['another version', withHead((one) => { one.version = KEPT_DOCUMENTS_VERSION + 1 })],
      ['another transcript', withHead((one) => { one.file = `${on.file}.other` })],
      // The digest of no bytes at all: what the edge of nothing read would be.
      ['no bytes', withHead((one) => { one.bytes = 0; one.edge = 'da39a3ee5e6b4b0d3255bfef95601890afd80709' })],
      ['bytes that are not a count', withHead((one) => { one.bytes = 12.5 })],
      ['more bytes than the transcript has', withHead((one) => { one.bytes = size + 1 })],
      ['another edge', withHead((one) => { one.edge = 'da39a3ee5e6b4b0d3255bfef95601890afd80709' })],
      ['no edge', withHead((one) => { delete one.edge })],
      ['a span that is not a number', withHead((one) => { one.tailLineBytes = 'long' })],
      ['a state the parser cannot go on from', withState((one) => { one.pending = [['toolu_x', 99]] })],
      ['a state that is not JSON', `${head}\n${body.slice(0, body.length / 2)}`],
      ['a head that is not JSON', `${head.slice(1)}\n${body}`],
      ['one line', head],
      ['nothing', '']
    ]
    for (const [what, text] of broken) {
      writeFileSync(file, text)
      const kept = createKeptDocuments({ dir: on.dir, parsers: 'parsers-1', later: () => undefined })
      expect(await kept.standing(on.file, size), what).toBeNull()
      expect(kept.stats().loads, what).toBe(0)
    }
    // And the file as it was written does stand: the cases above fail for what they say.
    writeFileSync(file, `${head}\n${body}`)
    const kept = createKeptDocuments({ dir: on.dir, parsers: 'parsers-1', later: () => undefined })
    expect(await kept.standing(on.file, size)).not.toBeNull()
    // Half a line less of the transcript than it reaches, by the size the reader saw.
    expect(await kept.standing(on.file, size - 1)).toBeNull()
  })
})

describe('what is kept', () => {
  it('is nothing of a transcript another harness wrote', async () => {
    const on = bed(
      textOf([
        JSON.stringify({ type: 'event_msg', timestamp: at(), payload: { type: 'user_message', message: 'ask' } }),
        JSON.stringify({ type: 'event_msg', timestamp: at(), payload: { type: 'agent_message', message: 'answer' } })
      ])
    )
    const daemon = on.daemon()
    for (const kind of ['codex', 'pi'] as const) {
      await daemon.reader.documentOf(on.file, kind)
      await daemon.kept.idle()
    }
    expect(daemon.kept.stats().keeps).toBe(0)
    expect(existsSync(on.dir)).toBe(false)
  })

  it('is not read for a file asked about as another harness\'s', async () => {
    const on = bed(textOf(session()))
    await readAndKeep(on)
    const second = on.daemon()
    // The document of this very file stands, and Claude's parser made it: no other parser goes on from it.
    await second.reader.documentOf(on.file, 'codex')
    expect(second.reader.memoStats()).toMatchObject({ wholeReads: 1, keptLoads: 0 })
    expect(await sayOf(second.reader, on.file, 'codex')).toBe(await sayOf(on.plain(), on.file, 'codex'))
  })

  it('is nothing of a file without a whole line', async () => {
    const on = bed('{"type":"user","message":{"role":"user","content":"half a li')
    const daemon = await readAndKeep(on)
    expect(daemon.kept.stats().keeps).toBe(0)
    // Once the line is whole it is.
    appendFileSync(on.file, 'ne"}}\n')
    await daemon.reader.documentOf(on.file)
    await daemon.kept.idle()
    expect(daemon.kept.stats().keeps).toBe(1)
    expect(headOf(on).bytes).toBe(statSync(on.file).size)
  })

  it('is written when a transcript is first read, and again once it gained what a document is due after', async () => {
    const lines = session()
    const on = bed(textOf(lines.slice(0, 3)))
    const first = textOf(lines.slice(0, 3))
    const daemon = on.daemon({ growthBytes: 1_000 })
    await daemon.reader.documentOf(on.file)
    await daemon.kept.idle()
    expect(daemon.kept.stats().keeps).toBe(1)
    expect(headOf(on).bytes).toBe(Buffer.byteLength(first))

    // Under what a document is due after: nothing is written.
    const little = textOf([said('a few words', null)])
    expect(Buffer.byteLength(little)).toBeLessThan(1_000)
    appendFileSync(on.file, little)
    await daemon.reader.documentOf(on.file)
    await daemon.kept.idle()
    expect(daemon.kept.stats().keeps).toBe(1)

    // Past it: written again, reaching where the file ends now.
    const much = textOf([said('x'.repeat(1_000), null)])
    appendFileSync(on.file, much)
    await daemon.reader.documentOf(on.file)
    await daemon.kept.idle()
    expect(daemon.kept.stats().keeps).toBe(2)
    expect(headOf(on).bytes).toBe(Buffer.byteLength(first + little + much))

    // A daemon that starts from a document counts from where that one reaches.
    const second = on.daemon({ growthBytes: 1_000 })
    appendFileSync(on.file, little)
    await second.reader.documentOf(on.file)
    await second.kept.idle()
    expect(second.kept.stats()).toMatchObject({ loads: 1, keeps: 0 })
    appendFileSync(on.file, much)
    await second.reader.documentOf(on.file)
    await second.kept.idle()
    expect(second.kept.stats()).toMatchObject({ loads: 1, keeps: 1 })
    expect(await sayOf(second.reader, on.file)).toBe(await sayOf(on.plain(), on.file))
  })

  it('is due by what the transcript gained, with two megabytes when nothing else is said', () => {
    const kept = createKeptDocuments({ dir: path.join(tmpdir(), 'kept-documents-unused'), later: () => undefined })
    expect(KEPT_DOCUMENT_GROWTH_BYTES).toBe(2 * 1024 * 1024)
    expect(kept.due(0, 0)).toBe(false)
    expect(kept.due(1, 0)).toBe(true)
    expect(kept.due(KEPT_DOCUMENT_GROWTH_BYTES + 99, 100)).toBe(false)
    expect(kept.due(KEPT_DOCUMENT_GROWTH_BYTES + 100, 100)).toBe(true)
  })

  it('is one file of two lines that only its owner reads, written whole', async () => {
    const lines = session()
    const on = bed(textOf(lines))
    await readAndKeep(on)
    expect(readdirSync(on.dir)).toEqual([path.basename(keptDocumentFileFor(on.file, on.dir))])
    const file = keptDocumentFileFor(on.file, on.dir)
    const text = readFileSync(file, 'utf8')
    expect(text.split('\n')).toHaveLength(2)
    const size = statSync(on.file).size
    const edge = readFileSync(on.file).subarray(size - DOCUMENT_EDGE_BYTES)
    expect(headOf(on)).toMatchObject({ version: KEPT_DOCUMENTS_VERSION, parsers: 'parsers-1', file: on.file, bytes: size })
    expect(edgeAfter(Buffer.alloc(0), edge).equals(edge)).toBe(true)
    // A file's mode is looked at where a file has one.
    if (process.platform !== 'win32') {
      expect(statSync(file).mode & 0o777).toBe(0o600)
      expect(statSync(on.dir).mode & 0o777).toBe(0o700)
    }
  })

  it('is the later of two documents written one right after the other', async () => {
    const on = bed(textOf(session()))
    const kept = createKeptDocuments({ dir: on.dir, parsers: 'parsers-1', later: () => undefined })
    // The first is long to write and the second short: written side by side, the first would land last.
    const long = createClaudeTraceAccumulator()
    long.feed([prompt('ask'), said('x'.repeat(24 * 1024 * 1024), null)])
    const edge = Buffer.from('a line\n')
    const both = [kept.keep(on.file, { bytes: 7, edge }, long.state()), kept.keep(on.file, { bytes: 70, edge }, createClaudeTraceAccumulator().state())]
    expect(await Promise.all(both)).toEqual([true, true])
    await kept.idle()
    expect(headOf(on).bytes).toBe(70)
    expect(readdirSync(on.dir)).toHaveLength(1)
    expect(kept.stats().keeps).toBe(2)
  })

  it('is written down when it is given: what the parser reads afterwards is not in it', async () => {
    const on = bed()
    const kept = createKeptDocuments({ dir: on.dir, parsers: 'parsers-1', later: () => undefined })
    const parser = createClaudeTraceAccumulator()
    const first = [prompt('ask'), said('one', null)]
    parser.feed(first)
    writeFileSync(on.file, textOf(first))
    const bytes = statSync(on.file).size
    const writing = kept.keep(on.file, { bytes, edge: edgeAfter(Buffer.alloc(0), readFileSync(on.file)) }, parser.state())
    // Fed more before the write is done.
    parser.feed([said('two', 'end_turn'), prompt('next')])
    await writing
    const standing = await kept.standing(on.file, bytes)
    expect(standing?.parser.blocks().map((block) => block.reply)).toEqual(['one'])
    expect(standing).toMatchObject({ bytes, lineCount: 2 })
  })

  it('does not fail a read when it cannot be written', async () => {
    const on = bed(textOf(session()))
    // A file where the directory would be.
    writeFileSync(on.dir, 'in the way')
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const daemon = await readAndKeep(on)
    expect(await sayOf(daemon.reader, on.file)).toBe(await sayOf(on.plain(), on.file))
    expect(daemon.kept.stats().keeps).toBe(0)
    expect(errors).toHaveBeenCalled()
  })
})

describe('the edge of what was read', () => {
  it('is the last bytes of everything read, however it came in pieces', () => {
    const next = seeded(7)
    const all = Buffer.from(Array.from({ length: 3_000 }, () => Math.floor(next() * 256)))
    for (let round = 0; round < 50; round += 1) {
      let edge: Buffer = Buffer.alloc(0)
      let read = 0
      while (read < all.length) {
        const more = 1 + Math.floor(next() * (round % 2 === 0 ? 40 : 700))
        edge = edgeAfter(edge, all.subarray(read, read + more))
        read = Math.min(all.length, read + more)
        expect(edge.equals(all.subarray(Math.max(0, read - DOCUMENT_EDGE_BYTES), read))).toBe(true)
      }
    }
  })

  it('is a copy: the bytes it was taken from can change after', () => {
    const piece = Buffer.from('x'.repeat(DOCUMENT_EDGE_BYTES + 10))
    const long = edgeAfter(Buffer.alloc(0), piece)
    const short = edgeAfter(Buffer.alloc(0), piece.subarray(0, 10))
    piece.fill(0x79)
    expect(long.toString()).toBe('x'.repeat(DOCUMENT_EDGE_BYTES))
    expect(short.toString()).toBe('x'.repeat(10))
  })
})

describe('old documents', () => {
  it('are removed once nobody wrote them for thirty days, with what a cut-short write left', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'kept-documents-sweep-'))
    roots.push(dir)
    const now = Date.now()
    const old = new Date(now - KEPT_DOCUMENT_MAX_AGE_MS - 60_000)
    for (const name of ['old.jsonl', 'old.jsonl.123.1.tmp', 'young.jsonl', 'young.jsonl.123.2.tmp', 'old.txt']) {
      writeFileSync(path.join(dir, name), 'x')
      if (name.startsWith('old')) utimesSync(path.join(dir, name), old, old)
    }
    expect(await sweepKeptDocuments(dir, now)).toBe(2)
    expect(readdirSync(dir).sort()).toEqual(['old.txt', 'young.jsonl', 'young.jsonl.123.2.tmp'])
    expect(await sweepKeptDocuments(path.join(dir, 'not-there'), now)).toBe(0)
  })

  it('are looked for once, some time after the first document is kept', async () => {
    const on = bed(textOf(session()))
    const asked: number[] = []
    const kept = createKeptDocuments({ dir: on.dir, parsers: 'parsers-1', growthBytes: 1, later: (_sweep, ms) => asked.push(ms) })
    const reader = new TraceReader(new WorkspaceStore(mkdtempSync(path.join(path.dirname(on.file), 'ws-'))), { keptDocuments: kept })
    await reader.documentOf(on.file)
    await kept.idle()
    appendFileSync(on.file, textOf([said('more', null)]))
    await reader.documentOf(on.file)
    await kept.idle()
    expect(kept.stats().keeps).toBe(2)
    expect(asked).toEqual([10 * 60_000])
  })
})

describe('the switch', () => {
  it('is on unless COOKREW_KEPT_DOCUMENTS says off', () => {
    expect(keptDocumentsEnabled({})).toBe(true)
    expect(keptDocumentsEnabled({ COOKREW_KEPT_DOCUMENTS: '1' })).toBe(true)
    for (const off of ['0', 'off', 'false', 'no', ' OFF ']) expect(keptDocumentsEnabled({ COOKREW_KEPT_DOCUMENTS: off })).toBe(false)
  })
})
