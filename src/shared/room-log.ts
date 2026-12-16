// THE ROOM'S CHAT (owner 2026-12-16): people and agents write to one room; only
// an @ reaches an agent. When someone @'s an agent (or `cookrew ask`s it), its
// prompt is the chat it has not seen since it was last @'d — what PEOPLE said
// after its cursor, the newest up to a cap — and the @ itself, one message a
// line as "Name: words", nothing else (owner 12-16: 「只包含users输入prompt聊天，
// 不用特殊说明。特殊说明我们在所谓的skill和CLI命令里面去体现」). What that prompt
// is, and the rest of the room (agents' replies, older messages), every agent
// is told in its system prompt (room-prompt.ts) and reads with `cookrew room`.
//
// Pure: the store (main/room-log.ts) keeps the entries and cursors on disk.

/** Who wrote a message: a person (no terminalId) or an agent's card. */
export interface RoomPerson {
  name: string
  terminalId?: string
}

/** say: words to the room; mention: words to an agent (@ or ask); reply: an agent's finished turn. */
export type RoomEntryKind = 'say' | 'mention' | 'reply'

export interface RoomEntry {
  id: number
  at: number
  kind: RoomEntryKind
  from: RoomPerson
  to?: RoomPerson[]
  text: string
}

/** How much of the unread chat rides along with an @ (report 12-16, option C). */
export interface RoomCap {
  entries: number
  chars: number
}

export const ROOM_CAP: RoomCap = { entries: 40, chars: 12_000 }

/** One entry's words as the block and the CLI show them: one line, capped. */
const LINE_CHARS = 600

export function isOwn(entry: RoomEntry, terminalId: string): boolean {
  return entry.from.terminalId === terminalId
}

function oneLine(text: string, cap: number): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length > cap ? `${flat.slice(0, cap - 1)}…` : flat
}

function clock(at: number): string {
  const d = new Date(at)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

/** "#41 14:02 You → @Webview Dev: words" — the one shape the block and the CLI print. */
export function entryLine(entry: RoomEntry, cap: number = LINE_CHARS): string {
  const to = entry.to?.length ? ` → ${entry.to.map((p) => `@${p.name}`).join(', ')}` : ''
  return `#${entry.id} ${clock(entry.at)} ${entry.from.name}${to}: ${oneLine(entry.text, cap)}`
}

export interface UnreadWindow {
  shown: RoomEntry[]
  /** Unread entries left out by the cap: the agent can search for them. */
  older: number
}

/** A person's message (the owner, a room member), not an agent's. */
export function byPerson(entry: RoomEntry): boolean {
  return !entry.from.terminalId
}

/**
 * What an agent has not seen: what people said after its cursor and before
 * `upTo` (the @ itself), the newest kept while they fit the cap. Agents'
 * replies are not in it: the agent reads them with `cookrew room`.
 */
export function unreadFor(entries: readonly RoomEntry[], terminalId: string, cursor: number, upTo: number, cap: RoomCap = ROOM_CAP): UnreadWindow {
  const unread = entries.filter((e) => e.id > cursor && e.id < upTo && byPerson(e) && !isOwn(e, terminalId))
  const shown: RoomEntry[] = []
  let chars = 0
  for (let i = unread.length - 1; i >= 0 && shown.length < cap.entries; i--) {
    const size = entryLine(unread[i]).length
    if (shown.length > 0 && chars + size > cap.chars) break
    chars += size
    shown.unshift(unread[i])
  }
  return { shown, older: unread.length - shown.length }
}

/** One message as a line of an @'s prompt: "Name: words". */
export function chatLine(name: string, words: string): string {
  return `${name}: ${words.trim()}`
}

/**
 * An @'s prompt: the unread chat, one message a line, and the @ last as its
 * sender's line; with nothing unread, the words alone, as they were written.
 */
export function chatPrompt(window: UnreadWindow, from: RoomPerson, words: string): string {
  if (window.shown.length === 0) return words
  return [...window.shown.map((e) => chatLine(e.from.name, e.text)), chatLine(from.name, words)].join('\n')
}

export interface RoomSearch {
  query?: string
  from?: string
  limit?: number
  /** Only entries with an id below this one (paging back). */
  before?: number
}

/** Every word of the query in the message (any case), newest first. */
export function searchRoom(entries: readonly RoomEntry[], search: RoomSearch): RoomEntry[] {
  const terms = (search.query ?? '').toLowerCase().split(/\s+/).filter(Boolean)
  const from = search.from?.toLowerCase().trim()
  const limit = Math.max(1, Math.min(200, search.limit ?? 20))
  const out: RoomEntry[] = []
  for (let i = entries.length - 1; i >= 0 && out.length < limit; i--) {
    const e = entries[i]
    if (search.before !== undefined && e.id >= search.before) continue
    if (from && e.from.name.toLowerCase() !== from) continue
    const hay = `${e.from.name} ${e.to?.map((p) => p.name).join(' ') ?? ''} ${e.text}`.toLowerCase()
    if (terms.every((t) => hay.includes(t))) out.push(e)
  }
  return out
}
