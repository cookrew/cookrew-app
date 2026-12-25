// WHAT EACH AGENT SAID LAST, for the Bench's rows (owner 2026-12-25: every agent by its last message,
// with that message, as an IM lists its chats). The board's ledger cannot say it: the old turn store
// stopped growing when the transcripts became the record (one-stream T4), so a card's words there can
// be days old. This reads the end of each card's own transcript instead.
//
// One read at a time, off the build: a build hands over the agents it saw, and a card is read when it
// is first seen, when its phase moves, once more shortly after (the harness may write its last line
// after the pane has gone quiet), and now and then while its turn runs.

import { open, stat } from 'node:fs/promises'
import { endedOnModelError, modelFailureOf, type ModelErrorEntry, type TurnFailure } from '../../shared/claude-failure'
import type { AgentPhase } from '../../shared/fleet'
import type { TerminalNodeData } from '../../shared/model'
import { isClaudeCommand } from '../../shared/claude-fork'
import { loopStateOf } from '../agent-sleep-evidence'
import { INTERRUPTED, stoppedByOwner } from '../../shared/session-turns'
import { claudeWatchFile } from '../claude-fork'
import type { StreamService } from '../stream-service'
import { readFileTail } from '../stream-finality'
import { firstRealLine, promptLine } from './lines'

export interface LastSaid {
  /** Epoch ms of the message. */
  readonly at: number
  /** Its words, uncut and unscrubbed: the builder does both (lines.ts). */
  readonly text: string
  /** A prompt nothing was said to yet; absent for the agent's own words. */
  readonly prompt?: true
  /** Why the turn failed, when this is the harness's record of a model error it gave up on (claude-failure.ts). */
  readonly failure?: TurnFailure
  /** After a failure: when the agent's own schedule wakes it again, 0 for a schedule with no known moment; absent when nothing will. */
  readonly goesOnAt?: number
  /** Its person stopped the turn after it: the message is what it had said by then, not its answer. */
  readonly stopped?: true
}

/** How long a running turn's words may lag. */
export const SAID_REFRESH_MS = 30_000
/** The second look after a phase moved. */
export const SAID_SETTLE_MS = 2_500
/** How far from the end a transcript is read for a message, widened while none is found. */
const WINDOWS = [256 * 1024, 2 * 1024 * 1024, 8 * 1024 * 1024] as const
/** Past the widest window the rest is read back in pieces of this size: a turn of tools alone runs for hours and tens of MB. */
const PIECE = 8 * 1024 * 1024
const NEWLINE = 0x0a
/** Kept per message: a line is cut far shorter. */
const TEXT_MAX = 2_000

interface TranscriptRow extends ModelErrorEntry {
  isMeta?: boolean
  isSidechain?: boolean
  isCompactSummary?: boolean
  timestamp?: string
  message?: { content?: unknown; stop_reason?: string | null }
}

const textOf = (content: unknown): string => {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content.flatMap((part) => (part?.type === 'text' && typeof part.text === 'string' ? [part.text] : [])).join('\n')
}

/** The newest message in a piece of a Claude transcript: the agent's own words, or a person's or an agent's prompt. */
export function claudeLastSaid(chunk: string, now: number = Date.now()): LastSaid | null {
  const rows = chunk.split('\n')
  // A model error is the last message, unless the turn's answer had finished before it (session-turns.ts reads it so).
  let failed: LastSaid | null = null
  let stopped: Pick<LastSaid, 'stopped'> = {}
  for (let i = rows.length - 1; i >= 0; i -= 1) {
    // Only these two kinds carry a message; the check spares parsing the large tool rows between them.
    if (!rows[i].includes('"text"') && !rows[i].includes('"type":"user"')) continue
    let row: TranscriptRow
    try {
      row = JSON.parse(rows[i]) as TranscriptRow
    } catch {
      continue // the window opened inside this line, or it is still being written
    }
    if (row.isSidechain === true || row.isMeta === true || row.isCompactSummary === true) continue
    if (row.type !== 'assistant' && row.type !== 'user') continue
    const at = Date.parse(row.timestamp ?? '')
    const text = textOf(row.message?.content)
    if (!Number.isFinite(at) || text === 'No response requested.') continue
    if (row.type === 'assistant' && firstRealLine(text) !== '') {
      if (failed !== null && row.message?.stop_reason !== 'end_turn') return failed
      if (!endedOnModelError(row)) return { at, text: text.slice(0, TEXT_MAX), ...stopped }
      const loop = loopStateOf(rows, now)
      const goesOnAt = loop.wakeAt !== null && loop.wakeAt > at ? loop.wakeAt : loop.cronArmed ? 0 : undefined
      failed = { at, text: text.slice(0, TEXT_MAX), failure: modelFailureOf(row), ...(goesOnAt !== undefined ? { goesOnAt } : {}) }
      continue
    }
    if (failed !== null && row.type === 'user' && promptLine(text) !== '') return failed
    // A background notice, a slash command and an interrupt are no one's message (lines.ts · promptLine).
    if (row.type === 'user' && promptLine(text) !== '') return { at, text: text.slice(0, TEXT_MAX), prompt: true, ...stopped }
    if (stoppedByOwner(row)) stopped = { stopped: true }
  }
  return failed
}

/** The transcript's last message, or null when it has none. */
export async function claudeFileLastSaid(file: string): Promise<LastSaid | null> {
  for (const bytes of WINDOWS) {
    const tail = await readFileTail(file, bytes)
    if (tail === null) return null
    const said = claudeLastSaid(tail.text)
    if (said !== null || tail.fromStart) return said
  }
  return await saidFurtherBack(file)
}

/** The last message of a long transcript, read back from its end a piece at a time, each row whole. */
async function saidFurtherBack(file: string): Promise<LastSaid | null> {
  try {
    const handle = await open(file, 'r')
    try {
      let end = (await handle.stat()).size
      let torn = Buffer.alloc(0) // the end of the row the piece before opened inside
      while (end > 0) {
        const start = Math.max(0, end - PIECE)
        const piece = Buffer.alloc(end - start)
        await handle.read(piece, 0, piece.length, start)
        const rows = Buffer.concat([piece, torn])
        const cut = start === 0 ? 0 : rows.indexOf(NEWLINE) + 1
        const whole = start === 0 || cut > 0
        const said = whole ? claudeLastSaid(rows.toString('utf8', cut)) : null
        if (said !== null) return said
        torn = whole ? rows.subarray(0, cut) : rows
        end = start
        await new Promise((resolve) => setImmediate(resolve)) // the main thread's other work goes between two pieces
      }
      return null
    } finally {
      await handle.close()
    }
  } catch (error) {
    console.error("A long transcript's last message was not read:", error)
    return null
  }
}

/** Whether nothing was said, and no turn stopped, in what a transcript grew by since it was `from` bytes long. */
async function silentSince(file: string, from: number, size: number): Promise<boolean> {
  if (from <= 0 || size <= from) return false
  const grown = await readFileTail(file, size - from + 1, size)
  // One byte early: without the line's end there, the last read stopped inside a row.
  return grown !== null && grown.text.startsWith('\n') && claudeLastSaid(grown.text) === null && !grown.text.includes(INTERRUPTED)
}

/** A joined reply's last paragraph: the harnesses read through the stream do not part a turn's messages. */
const lastParagraph = (reply: string): string => reply.split(/\n{2,}/).findLast((part) => firstRealLine(part) !== '') ?? ''

/** Reads one card's last message; the same transcript, unmoved, is not read again. */
export function lastSaidReader(stream: Pick<StreamService, 'tailState'> | undefined): (node: TerminalNodeData) => Promise<LastSaid | null> {
  const read = new Map<string, { stamp: string; file: string; size: number; said: LastSaid | null }>()
  return async (node) => {
    if (isClaudeCommand(node.command)) {
      const file = claudeWatchFile(node)
      if (file === null) return null
      const found = await stat(file).catch(() => null)
      if (found === null) return null // never written: a card no one has spoken to
      const stamp = `${file}:${found.size}:${found.mtimeMs}`
      const held = read.get(node.id)
      if (held?.stamp === stamp) return held.said
      // A turn of tools alone keeps its last message without the long way back. A failure is read whole: what follows it says when the agent goes on.
      const keeps = held?.file === file && held.said !== null && held.said.failure === undefined && (await silentSince(file, held.size, found.size))
      const said = keeps ? held.said : await claudeFileLastSaid(file)
      read.set(node.id, { stamp, file, size: found.size, said })
      return said
    }
    const block = (await stream?.tailState(node.id))?.block
    if (!block) return null
    const reply = lastParagraph(block.reply)
    if (reply !== '') return { at: block.endedAt, text: reply.slice(0, TEXT_MAX) }
    return promptLine(block.prompt) !== '' ? { at: block.startedAt, text: block.prompt.slice(0, TEXT_MAX), prompt: true } : null
  }
}

export interface LastSaidBook {
  /** What is known now, by terminal id. An entry is replaced, never edited. */
  held: () => ReadonlyMap<string, LastSaid>
  /** The agents of a build, with their phases: queues the ones worth a read. */
  see: (agents: ReadonlyArray<{ node: TerminalNodeData; phase: AgentPhase }>) => void
  onChange: (listener: () => void) => () => void
  close: () => void
}

interface Seen {
  phase: AgentPhase
  readAt: number
}

export function createLastSaidBook(read: (node: TerminalNodeData) => Promise<LastSaid | null>, now: () => number = Date.now): LastSaidBook {
  let held: ReadonlyMap<string, LastSaid> = new Map()
  let seen: ReadonlyMap<string, Seen> = new Map()
  const queue = new Map<string, TerminalNodeData>()
  const timers = new Set<ReturnType<typeof setTimeout>>()
  const listeners = new Set<() => void>()
  let running = false
  let closed = false

  const drain = async (): Promise<void> => {
    if (running) return
    running = true
    try {
      while (queue.size > 0 && !closed) {
        const [node] = queue.values()
        const id = node.id
        queue.delete(id)
        try {
          const said = await read(node)
          const before = held.get(id)
          if (said !== null && (before === undefined || before.at !== said.at || before.text !== said.text || before.stopped !== said.stopped)) {
            held = new Map(held).set(id, said)
            for (const listener of listeners) listener()
          }
        } catch (error) {
          console.error("An agent's last message was not read:", error)
        }
        await new Promise((resolve) => setImmediate(resolve)) // the main thread's other work goes between two cards
      }
    } finally {
      running = false
    }
  }
  const ask = (node: TerminalNodeData): void => {
    queue.set(node.id, node)
    void drain()
  }

  return {
    held: () => held,
    see: (agents) => {
      if (closed) return
      const at = now()
      const next = new Map<string, Seen>()
      for (const { node, phase } of agents) {
        const before = seen.get(node.id)
        const moved = before === undefined || before.phase !== phase
        if (before !== undefined && !moved && (phase !== 'thinking' || at - before.readAt < SAID_REFRESH_MS)) {
          next.set(node.id, before)
          continue
        }
        next.set(node.id, { phase, readAt: at })
        ask(node)
        if (before === undefined || !moved) continue
        const timer = setTimeout(() => {
          timers.delete(timer)
          ask(node)
        }, SAID_SETTLE_MS)
        timer.unref?.()
        timers.add(timer)
      }
      seen = next
      if ([...held.keys()].some((id) => !next.has(id))) held = new Map([...held].filter(([id]) => next.has(id)))
    },
    onChange: (listener) => {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    close: () => {
      closed = true
      queue.clear()
      for (const timer of timers) clearTimeout(timer)
      timers.clear()
    }
  }
}
