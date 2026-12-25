// WHAT THE PARSER MADE OF A TRANSCRIPT, KEPT FOR THE NEXT DAEMON.
//
// WHAT WAS MEASURED (2026-12-25, the owner's Mac). The trace reader keeps what
// it parsed of a transcript in memory and reads only what the file gains
// (trace.ts). A daemon that starts has none of it: nineteen minutes after an
// update, with no phone connected, it had read 28 transcripts whole again,
// 1,237 MB, to hold 18 MB of them, each read keeping the thread for up to
// 0.23 s. An update restarts the daemon several times a day.
//
// AND AFTER (the same day, the same Mac's transcripts, a reader that has
// nothing of them). The thirteen largest written within three days, 1,300 MB:
// 4.98 s from their first lines, the slowest one 2.27 s; from the documents
// kept of them (9.2 MB) 46 ms, the slowest 16 ms. The ninety-three newest,
// 1,288 MB: 7.84 s, and 0.14 s from 18.6 MB of documents. Every answer the
// same bytes as a reader's that keeps nothing.
//
// WHAT IS KEPT. The parser's fold written down (shared/claude-trace-state.ts)
// at a line of the transcript, with how many bytes of the file it was fed and
// the last of those bytes. A daemon that has nothing of a transcript makes the
// parser again from that and reads the file on from there. The transcript
// stays the only authority: a kept document is used whole or not at all, and
// deleting the directory costs one read of each transcript and nothing else.
//
// IT STANDS WHILE THE TRANSCRIPT STILL BEGINS WITH WHAT WAS READ. A session
// file is only ever written at its end, so one that is at least as long, and
// has the same bytes just before the place the document reaches (`edge`),
// begins with the lines the parser was fed. A file that is shorter, or was cut
// back and written over, has other bytes there and is read whole.
//
// WRITTEN AGAIN ONLY AS THE FILE GROWS BY KEPT_DOCUMENT_GROWTH_BYTES. Writing a
// document is writing all of it, so it is not done at every line: what a
// transcript gained since is read and parsed by the next daemon, which is a
// few milliseconds for that much.
//
// ONLY CLAUDE'S: its transcripts were 99% of the bytes on that Mac, and its
// parser is one fold over one file. A Codex rollout carries on from another
// file (codex-lineage.ts).
//
// A DOCUMENT KEPT BY OTHER PARSERS IS NOT READ: each carries the digest of the
// parsers it was made by (kept-turns.ts · KEPT_TURNS_PARSERS), as a kept
// answer does. What the reader counts beside the parser is in that digest too
// (trace-lines.ts, trace-span.ts). What is written here, and how trace.ts
// hands it over, is not: a change there raises KEPT_DOCUMENTS_VERSION.

import { createHash } from 'node:crypto'
import { mkdir, open, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { claudeTraceStateOf, type ClaudeTraceState } from '../shared/claude-trace-state'
import { createClaudeTraceAccumulator, type ClaudeTraceAccumulator } from '../shared/trace-blocks'
import { PRIVATE_DIR_MODE, PRIVATE_FILE_MODE } from './atomic-file'
import { KEPT_TURNS_PARSERS } from './kept-turns'

/** 1 (2026-12-25): the Claude parser's state, the bytes it was fed, the last block's span. */
export const KEPT_DOCUMENTS_VERSION = 1

/** A document is written again once its transcript gained this much since. */
export const KEPT_DOCUMENT_GROWTH_BYTES = 2 * 1024 * 1024

/** A kept document nobody rewrote for this long is removed; the next ask reads
 *  the transcript once. */
export const KEPT_DOCUMENT_MAX_AGE_MS = 30 * 24 * 3_600_000

/** How many of the last bytes a document was read from are remembered. */
export const DOCUMENT_EDGE_BYTES = 256

/** How long after the first document is kept the old ones are looked for. */
const SWEEP_AFTER_MS = 10 * 60_000

/** The words that turn keeping off (the same four as kept turns'). */
const OFF_WORDS = /^(0|off|false|no)$/i

/** COOKREW_KEPT_DOCUMENTS=0 reads every transcript from its first line, as before. */
export function keptDocumentsEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = env.COOKREW_KEPT_DOCUMENTS
  return raw === undefined || !OFF_WORDS.test(raw.trim())
}

/** How far a document reaches into its transcript, and what the reader counts beside the parser. */
export interface KeptDocumentFacts {
  /** The bytes of the transcript the parser was fed: whole lines, from the first. */
  bytes: number
  /** The bytes of the lines from the last block's opener on (trace.ts · tailLineBytesAfter). */
  tailLineBytes?: number
  /** The last DOCUMENT_EDGE_BYTES of those bytes, fewer when there are fewer. */
  edge: Buffer
}

/** A document that stands: the parser made again, to be fed the file from `bytes` on. */
export interface KeptDocument extends KeptDocumentFacts {
  parser: ClaudeTraceAccumulator
  /** The lines the parser was fed. */
  lineCount: number
}

export interface KeptDocumentsStats {
  /** Transcripts gone on with from a kept document, and the bytes of them that were not read for it. */
  loads: number
  loadBytes: number
  /** Documents written, and their bytes. */
  keeps: number
  keepBytes: number
}

export interface KeptDocumentsStore {
  /** The kept document of a transcript `size` bytes long, when the transcript still begins with what it was read from. */
  standing(transcript: string, size: number): Promise<KeptDocument | null>
  /** Whether a document reaching `bytes` is to be kept now, when the one kept reaches `keptBytes` (0: none was). */
  due(bytes: number, keptBytes: number): boolean
  /**
   * Keeps a document that is due. The state is written down before this
   * returns: its lists are the parser's own, and the next feed changes them.
   * Says whether it was kept; never throws, so a caller need not wait for it.
   */
  keep(transcript: string, facts: KeptDocumentFacts, state: ClaudeTraceState): Promise<boolean>
  /** Resolves once no document is being written. */
  idle(): Promise<void>
  stats(): KeptDocumentsStats
}

export interface KeptDocumentsDeps {
  dir: string
  /** The parsers this daemon reads with. Default: the build's (KEPT_TURNS_PARSERS). */
  parsers?: string
  /** How much a transcript gains before its document is written again. Default: KEPT_DOCUMENT_GROWTH_BYTES. */
  growthBytes?: number
  now?: () => number
  /** Runs `sweep` once, later. Injected so a test decides when. */
  later?: (sweep: () => void, ms: number) => void
}

/** The first line of a kept file: what the state on the second was read from. */
interface KeptHead {
  version: number
  parsers: string
  /** The transcript, by its path: the file's own name is only a digest of it. */
  file: string
  bytes: number
  /** A digest of the last DOCUMENT_EDGE_BYTES before `bytes`. */
  edge: string
  tailLineBytes?: number
}

const digestOf = (bytes: Buffer | string): string => createHash('sha1').update(bytes).digest('hex')

/**
 * The edge after more whole lines were read: the last DOCUMENT_EDGE_BYTES of
 * the old edge and `complete` together. Always a copy: `complete` is part of a
 * buffer its reader lets go.
 */
export function edgeAfter(edge: Buffer, complete: Buffer): Buffer {
  if (complete.length >= DOCUMENT_EDGE_BYTES) return Buffer.from(complete.subarray(complete.length - DOCUMENT_EDGE_BYTES))
  const kept = edge.subarray(Math.max(0, edge.length - (DOCUMENT_EDGE_BYTES - complete.length)))
  return Buffer.concat([kept, complete])
}

/** The kept file of a transcript: named by a digest of its path, which is not a name a file can have. */
export function keptDocumentFileFor(transcript: string, dir: string): string {
  return path.join(dir, `${digestOf(transcript)}.jsonl`)
}

/** `length` bytes of a file from `start`, or null when they cannot all be read. */
async function readRange(file: string, start: number, length: number): Promise<Buffer | null> {
  try {
    const handle = await open(file, 'r')
    try {
      const buffer = Buffer.alloc(length)
      const { bytesRead } = await handle.read(buffer, 0, length, start)
      return bytesRead === length ? buffer : null
    } finally {
      await handle.close()
    }
  } catch {
    return null
  }
}

/** A kept file's first line, or null for anything these parsers did not write about this transcript. */
function headOf(text: string, parsers: string, transcript: string): KeptHead | null {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return null
  }
  if (typeof raw !== 'object' || raw === null) return null
  const head = raw as Partial<KeptHead>
  if (head.version !== KEPT_DOCUMENTS_VERSION || head.parsers !== parsers || head.file !== transcript) return null
  if (typeof head.bytes !== 'number' || !Number.isInteger(head.bytes) || head.bytes <= 0) return null
  if (typeof head.edge !== 'string') return null
  if (head.tailLineBytes !== undefined && typeof head.tailLineBytes !== 'number') return null
  return head as KeptHead
}

/** The state on a kept file's second line, or null for one the parser could not go on from. */
function stateOf(text: string): ClaudeTraceState | null {
  try {
    return claudeTraceStateOf(JSON.parse(text))
  } catch {
    return null
  }
}

/** Written beside the file and moved over it, so a reader never sees half of one. */
async function writeKept(file: string, tmp: string, text: string): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true, mode: PRIVATE_DIR_MODE })
  try {
    await writeFile(tmp, text, { mode: PRIVATE_FILE_MODE })
    await rename(tmp, file)
  } catch (error) {
    await rm(tmp, { force: true })
    throw error
  }
}

export function createKeptDocuments(deps: KeptDocumentsDeps): KeptDocumentsStore {
  const now = deps.now ?? Date.now
  const parsers = deps.parsers ?? KEPT_TURNS_PARSERS
  const growthBytes = deps.growthBytes ?? KEPT_DOCUMENT_GROWTH_BYTES
  const later =
    deps.later ??
    ((sweep: () => void, ms: number): void => {
      setTimeout(sweep, ms).unref?.()
    })
  const counts = { loads: 0, loadBytes: 0, keeps: 0, keepBytes: 0 }
  let writes = 0
  let sweepAsked = false
  /** The write under way for each kept file: a later one of the same file waits for it, so the later one stays. */
  const writing = new Map<string, Promise<boolean>>()

  const write = async (file: string, text: string): Promise<boolean> => {
    try {
      writes += 1
      await writeKept(file, `${file}.${process.pid}.${writes}.tmp`, text)
      counts.keeps += 1
      counts.keepBytes += Buffer.byteLength(text)
      if (!sweepAsked) {
        sweepAsked = true
        later(() => void sweepKeptDocuments(deps.dir, now()), SWEEP_AFTER_MS)
      }
      return true
    } catch (error) {
      // Not kept: the next daemon reads the transcript, as this one did.
      console.error('kept documents: could not keep a document:', error)
      return false
    }
  }

  return {
    async standing(transcript, size) {
      let text: string
      try {
        text = await readFile(keptDocumentFileFor(transcript, deps.dir), 'utf8')
      } catch {
        // Nothing kept yet is the usual first read, not a failure.
        return null
      }
      const cut = text.indexOf('\n')
      const head = cut < 0 ? null : headOf(text.slice(0, cut), parsers, transcript)
      if (head === null || head.bytes > size) return null
      const edge = await readRange(transcript, head.bytes - Math.min(DOCUMENT_EDGE_BYTES, head.bytes), Math.min(DOCUMENT_EDGE_BYTES, head.bytes))
      // The bytes it was read up to are still there: the file was not cut back and written over.
      if (edge === null || digestOf(edge) !== head.edge) return null
      const state = stateOf(text.slice(cut + 1))
      if (state === null) return null
      counts.loads += 1
      counts.loadBytes += head.bytes
      return {
        parser: createClaudeTraceAccumulator(state),
        bytes: head.bytes,
        lineCount: state.at + 1,
        ...(head.tailLineBytes !== undefined ? { tailLineBytes: head.tailLineBytes } : {}),
        edge
      }
    },

    due: (bytes, keptBytes) => bytes > 0 && (keptBytes === 0 || bytes - keptBytes >= growthBytes),

    keep(transcript, facts, state) {
      let body: string
      try {
        body = JSON.stringify(state)
      } catch (error) {
        console.error('kept documents: could not write a state down:', error)
        return Promise.resolve(false)
      }
      const head: KeptHead = {
        version: KEPT_DOCUMENTS_VERSION,
        parsers,
        file: transcript,
        bytes: facts.bytes,
        edge: digestOf(facts.edge),
        ...(facts.tailLineBytes !== undefined ? { tailLineBytes: facts.tailLineBytes } : {})
      }
      const file = keptDocumentFileFor(transcript, deps.dir)
      // JSON has no line break of its own: the first one in the file parts the two.
      const text = `${JSON.stringify(head)}\n${body}`
      const kept = (writing.get(file) ?? Promise.resolve(true)).then(() => write(file, text))
      writing.set(file, kept)
      void kept.finally(() => {
        if (writing.get(file) === kept) writing.delete(file)
      })
      return kept
    },

    async idle() {
      while (writing.size > 0) await Promise.all([...writing.values()])
    },

    stats: () => ({ ...counts })
  }
}

/** Removes the kept documents nobody rewrote for KEPT_DOCUMENT_MAX_AGE_MS, and
 *  what a write that was cut short left behind. Says how many files it removed. */
export async function sweepKeptDocuments(dir: string, at: number, maxAgeMs = KEPT_DOCUMENT_MAX_AGE_MS): Promise<number> {
  let names: string[]
  try {
    names = await readdir(dir)
  } catch {
    return 0
  }
  let removed = 0
  for (const name of names) {
    if (!name.endsWith('.jsonl') && !name.endsWith('.tmp')) continue
    const file = path.join(dir, name)
    const age = await stat(file).then((info) => at - info.mtimeMs, () => null)
    // One that is gone already was moved over by a write, or removed by another sweep.
    if (age === null || age < maxAgeMs) continue
    try {
      await rm(file, { force: true })
      removed += 1
    } catch (error) {
      console.error('kept documents: could not remove an old document:', error)
    }
  }
  return removed
}
