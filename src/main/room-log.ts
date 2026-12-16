// The room's chat on disk (shared/room-log.ts says what it is): one
// append-only JSONL per workspace, and each agent's cursor — the id of the
// last @ it was given — beside it.
//
//   ~/.cookrew/room-log/<workspaceId>.jsonl          one RoomEntry per line
//   ~/.cookrew/room-log/<workspaceId>.cursors.json   { terminalId: entryId }

import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { cookrewHome } from './cookrew-home'
import { writeFileAtomic } from './atomic-file'
import { chatPrompt, unreadFor, ROOM_CAP, type RoomCap, type RoomDelivery, type RoomEntry, type RoomEntryKind, type RoomPerson, type UnreadWindow } from '../shared/room-log'

const WORKSPACE = /^[A-Za-z0-9_-]{1,80}$/
/** Entries kept in memory per room; the file keeps everything. */
const KEEP = 5000
/** A reply is the agent's finished turn: the room keeps its head, the agent's own history keeps the rest. */
const REPLY_CHARS = 4000
const TEXT_CHARS = 20_000

export interface RoomGiven {
  terminalId: string
  /** What it is given: its unread chat a line a message and the @ last, or the words alone. */
  prompt: string
  window: UnreadWindow
}

export interface RoomMention {
  /** One entry for the message, however many it names. */
  entry: RoomEntry
  /** Each named agent's own words-and-block, in the order they were named. */
  given: RoomGiven[]
}

export class RoomLog {
  private readonly rooms = new Map<string, RoomEntry[]>()
  private readonly cursors = new Map<string, Record<string, number>>()

  constructor(
    private readonly dir: string = path.join(cookrewHome(), 'room-log'),
    private readonly now: () => number = Date.now,
    private readonly cap: RoomCap = ROOM_CAP
  ) {}

  private file(workspaceId: string, suffix: string): string {
    if (!WORKSPACE.test(workspaceId)) throw new Error(`Not a workspace id: ${workspaceId}`)
    return path.join(this.dir, `${workspaceId}${suffix}`)
  }

  /** The room's entries, oldest first (the newest KEEP). */
  entries(workspaceId: string): readonly RoomEntry[] {
    const held = this.rooms.get(workspaceId)
    if (held) return held
    const file = this.file(workspaceId, '.jsonl')
    const out: RoomEntry[] = []
    if (existsSync(file)) {
      for (const line of readFileSync(file, 'utf8').split('\n')) {
        if (!line.trim()) continue
        try {
          const e = JSON.parse(line) as RoomEntry
          if (typeof e.id === 'number' && typeof e.text === 'string' && e.from && typeof e.from.name === 'string') out.push(e)
        } catch {
          // A torn last line (a crash mid-append) is skipped, never fatal.
        }
      }
    }
    const kept = out.slice(-KEEP)
    this.rooms.set(workspaceId, kept)
    return kept
  }

  append(workspaceId: string, input: { kind: RoomEntryKind; from: RoomPerson; to?: RoomPerson[]; text: string }): RoomEntry {
    const text = input.text.trim().slice(0, input.kind === 'reply' ? REPLY_CHARS : TEXT_CHARS)
    if (!text) throw new Error('Nothing to say')
    const held = this.entries(workspaceId) as RoomEntry[]
    const entry: RoomEntry = {
      id: (held.at(-1)?.id ?? 0) + 1,
      at: this.now(),
      kind: input.kind,
      from: input.from,
      ...(input.to?.length ? { to: input.to } : {}),
      text
    }
    mkdirSync(this.dir, { recursive: true })
    appendFileSync(this.file(workspaceId, '.jsonl'), `${JSON.stringify(entry)}\n`, 'utf8')
    held.push(entry)
    if (held.length > KEEP) held.splice(0, held.length - KEEP)
    return entry
  }

  private cursorBook(workspaceId: string): Record<string, number> {
    const held = this.cursors.get(workspaceId)
    if (held) return held
    let book: Record<string, number> = {}
    try {
      book = JSON.parse(readFileSync(this.file(workspaceId, '.cursors.json'), 'utf8')) as Record<string, number>
    } catch {
      book = {}
    }
    this.cursors.set(workspaceId, book)
    return book
  }

  /** The id of the last @ this agent was given; 0 when it never was. */
  cursorOf(workspaceId: string, terminalId: string): number {
    const at = this.cursorBook(workspaceId)[terminalId]
    return typeof at === 'number' ? at : 0
  }

  private setCursor(workspaceId: string, terminalId: string, id: number): void {
    const book = { ...this.cursorBook(workspaceId), [terminalId]: id }
    this.cursors.set(workspaceId, book)
    mkdirSync(this.dir, { recursive: true })
    writeFileAtomic(this.file(workspaceId, '.cursors.json'), JSON.stringify(book))
  }

  /**
   * An agent starting in the room: one never @'d before begins reading here,
   * so its first @ brings what was said after it joined, not the room's whole
   * past (owner 12-16 QA: a new agent's first @ carried the morning's chat).
   */
  join(workspaceId: string, terminalId: string): void {
    if (typeof this.cursorBook(workspaceId)[terminalId] === 'number') return
    this.setCursor(workspaceId, terminalId, this.entries(workspaceId).at(-1)?.id ?? 0)
  }

  /** What the agent has not been given yet, without moving its cursor (`cookrew room unread`). */
  unread(workspaceId: string, terminalId: string, cap: RoomCap = this.cap): UnreadWindow {
    return unreadFor(this.entries(workspaceId), terminalId, this.cursorOf(workspaceId, terminalId), Number.MAX_SAFE_INTEGER, cap)
  }

  /**
   * Words to the agents they name (an @ of several, or one ask): logged once
   * as a mention, each given what it has not seen since its own last @
   * (capped), and each one's cursor moved onto this @.
   */
  mention(workspaceId: string, from: RoomPerson, targets: ReadonlyArray<RoomPerson & { terminalId: string }>, words: string): RoomMention {
    const named = targets.filter((t, i) => targets.findIndex((o) => o.terminalId === t.terminalId) === i)
    if (named.length === 0) throw new Error('Name an agent')
    const entry = this.append(workspaceId, { kind: 'mention', from, to: named.map((t) => ({ name: t.name, terminalId: t.terminalId })), text: words })
    const given = named.map((t) => {
      const window = unreadFor(this.entries(workspaceId), t.terminalId, this.cursorOf(workspaceId, t.terminalId), entry.id, this.cap)
      this.setCursor(workspaceId, t.terminalId, entry.id)
      return { terminalId: t.terminalId, window, prompt: chatPrompt(window, from, words) }
    })
    return { entry, given }
  }
}

/** What deliveryOf asks of the dispatches: the link an @ made, the ledger, and a dispatch's state. */
export interface DeliveryLookups {
  /** The dispatch an @ made for an agent, by `${entryId}:${terminalId}`, while this app has run. */
  linked: (key: string) => string | undefined
  /** The first dispatch to an agent made in [from, to): the ledger's, across a restart. */
  firstFor: (agentId: string, from: number, to: number) => string | undefined
  /** A dispatch's state and why it ended; undefined when it is not known. */
  lookup: (dispatchId: string) => { state?: string; error?: string } | undefined
}

/**
 * How a person's @ fared with each agent it named (owner 12-16, L250: a quarter of the words sent to
 * agents never got there, and nothing said so): its dispatch's state, found by the link the @ made,
 * or after a restart by the first dispatch to that agent after the @ and before its next @ (10
 * minutes at most). 'sending' while no dispatch is known.
 */
export function deliveryOf(entries: readonly RoomEntry[], e: RoomEntry, d: DeliveryLookups): RoomDelivery[] {
  return (e.to ?? []).flatMap((t) => {
    if (!t.terminalId) return []
    const tid = t.terminalId
    let id = d.linked(`${e.id}:${tid}`)
    if (!id) {
      const next = entries.find((x) => x.id > e.id && x.kind === 'mention' && x.to?.some((p) => p.terminalId === tid))
      id = d.firstFor(tid, e.at - 1000, Math.min(next ? next.at : Infinity, e.at + 10 * 60_000))
    }
    const seen = id ? d.lookup(id) : undefined
    if (!seen?.state) return [{ terminalId: tid, state: 'sending' }]
    return [{ terminalId: tid, state: seen.state, ...(seen.error ? { error: seen.error } : {}) }]
  })
}
