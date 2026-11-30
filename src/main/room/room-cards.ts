import { FixedWindowLimiter } from '../../shared/fixed-window-limiter'
import { browserTabs, type BrowserNodeData, type CanvasNode, type NoteNodeData } from '../../shared/model'
import { memberCardKind, memberMaySee, type CardKind } from '../../shared/room-chat'
import {
  mayOperateBrowser,
  memberAddress,
  memberBrowserAccess,
  memberNoteAccess,
  parseGrant,
  parseMemberBrowse,
  parseNoteWrite,
  type CardCaller,
  type MemberBrowse,
  type MemberCard,
  type MemberCards,
  type MemberGrants,
  type MemberNote
} from '../../shared/room-cards'
import type { BrowseOutcome } from './room-browse'
import type { RoomGrants } from './room-grants'

/**
 * THE CARDS OF A ROOM ON THIS SANDBOX (Room UX v5 §3; owner 2026-12-01: a Room
 * is a shared sandbox where people and the agent get work done):
 *
 *   agent    the room's agent (its CHAT is the room, served by routes.ts);
 *   note     any note of the room's workspace, read and written by a member,
 *            the writer recorded as its author; never a locked or secrets note
 *            (shared/room-cards.ts · memberNoteAccess). No delete, no export;
 *   browser  any card whose every tab is a plain public page, its picture to
 *            every member, OPERATED by its creator or a member the creator
 *            granted (mayOperateBrowser, room-grants.ts). The sandbox's own
 *            account — the owner, and the room's agent, which runs as it — is
 *            never gated here.
 *
 * STRICTLY BY ID, IN ONE WORKSPACE. A card is the node with that id on the room
 * agent's own canvas, nothing else: no name is ever resolved, so a card of the
 * same name in another workspace is never reached, and a card of another
 * workspace, a terminal, or a browser on a page outside the room reads "not
 * found", the same as a card that does not exist.
 *
 * Membership and the room's state are the door's to check, on every call
 * (card-routes.ts); a grant is read here from disk on every call.
 */

export interface ThumbLike {
  readonly data: Buffer
  readonly type: string
  /** When these pixels first arrived (browser-thumb-cache.ts · ThumbFrame.at): the picture's version. */
  readonly at: number
}

export interface RoomCardsDeps {
  /** The room's agent card now (the one whose CHAT is the room); null before it exists. */
  readonly roomCard: () => string | null
  /** The workspace that holds a card: its id, its name and its cards; null when none does. */
  readonly canvasOf: (cardId: string) => { readonly workspaceId: string; readonly workspace: string; readonly nodes: readonly CanvasNode[] } | null
  readonly cardStatus: (cardId: string) => string
  /** This sandbox's account: the creator of every card that names none. Null while signed out. */
  readonly owner: () => string | null
  /** The creators' grants (room-grants.ts). Absent: nobody is granted any card. */
  readonly grants?: RoomGrants
  /** A browser card's picture: of a page already running (never one launched for a member). */
  readonly thumb: (browserId: string) => Promise<ThumbLike | null>
  /** Write a note's words whole, its author recorded; the note after, or null when it is gone. Absent: no note is written. */
  readonly writeNote?: (cardId: string, content: string, author: string) => NoteNodeData | null
  /** Make a note in this workspace, beside the room's agent card; absent: no note is made. */
  readonly createNote?: (workspaceId: string, content: string, author: string, near: string) => NoteNodeData | null
  /** Do one action on a browser card's page (room-browse.ts); 'unavailable' when it has no page here. Absent: none is done. */
  readonly browse?: (card: BrowserNodeData, action: MemberBrowse) => Promise<BrowseOutcome | 'unavailable'>
  readonly now?: () => number
}

export interface CardAnswer {
  readonly status: number
  readonly body: unknown
}

export interface RoomCards {
  list(caller: CardCaller): CardAnswer
  thumb(cardId: string, who: string): Promise<CardAnswer>
  note(cardId: string, who: string): CardAnswer
  /** POST api/room/cards/:id/note `{ content }`. */
  writeNote(cardId: string, caller: CardCaller, body: unknown): CardAnswer
  /** POST api/room/cards `{ kind: 'note', content }`. */
  newNote(caller: CardCaller, body: unknown): CardAnswer
  /** POST api/room/cards/:id/browse, one MemberBrowse. */
  browse(cardId: string, caller: CardCaller, body: unknown): Promise<CardAnswer>
  /** GET api/room/cards/:id/grants: the owner's only. */
  grants(cardId: string, caller: CardCaller): CardAnswer
  /** POST api/room/cards/:id/grants `{ username, on }`: the owner's only; `members` is the room's guest list now. */
  grant(cardId: string, caller: CardCaller, body: unknown, members: readonly string[]): CardAnswer
}

/** Reads one member may make in a minute: the list and notes together (the window reads the list every 10 s). */
export const CARD_READS_PER_MIN = 60
/** Pictures one member may ask for, of one card, in a minute (the window asks every 4 s). */
export const THUMBS_PER_MIN = 20
/** Note writes and new notes one member may make in a minute. */
export const NOTE_WRITES_PER_MIN = 30
/** Presses, keys, typing and addresses one member may send in a minute. */
export const BROWSE_PER_MIN = 240

const NOT_FOUND: CardAnswer = { status: 404, body: { error: 'Not found' } }
const BUSY: CardAnswer = { status: 429, body: { error: 'Too many requests. Wait a minute.' } }
const OWNER_ONLY: CardAnswer = { status: 403, body: { error: 'owner_only' } }
const ORDER: Record<CardKind, number> = { agent: 0, browser: 1, note: 2, terminal: 3 }

const linesOf = (content: string): number => (content === '' ? 0 : content.split('\n').length)
const noteBody = (node: NoteNodeData): MemberNote => ({ id: node.id, name: node.name, content: node.content, author: node.author ?? null })

export function createRoomCards(deps: RoomCardsDeps): RoomCards {
  const now = deps.now ?? Date.now
  const reads = new FixedWindowLimiter(CARD_READS_PER_MIN, 60_000, now)
  const thumbs = new FixedWindowLimiter(THUMBS_PER_MIN, 60_000, now)
  const writes = new FixedWindowLimiter(NOTE_WRITES_PER_MIN, 60_000, now)
  const actions = new FixedWindowLimiter(BROWSE_PER_MIN, 60_000, now)

  /** The room's canvas: the room agent's own workspace, and null before the room has an agent. */
  const canvas = (): { readonly roomCard: string; readonly workspaceId: string; readonly workspace: string; readonly nodes: readonly CanvasNode[] } | null => {
    const roomCard = deps.roomCard()
    if (roomCard === null) return null
    const found = deps.canvasOf(roomCard)
    return found === null ? null : { roomCard, ...found }
  }

  const browserOpen = (node: BrowserNodeData): boolean => memberBrowserAccess({ urls: browserTabs(node).map((tab) => tab.url) }).ok
  const noteOpen = (node: NoteNodeData): boolean => memberNoteAccess({ locked: node.locked, name: node.name, customName: node.customName, content: node.content }).ok

  /** May a member see this card at all, as what kind? Null: not at all. */
  const seen = (node: CanvasNode, roomCard: string): CardKind | null => {
    const kind = memberCardKind(node, roomCard)
    if (!memberMaySee(kind)) return null
    if (node.kind === 'browser' && !browserOpen(node)) return null
    if (node.kind === 'note' && !noteOpen(node)) return null
    return kind
  }

  /** The card with this id on the room's canvas, if a member may see it as this kind. */
  function visible(cardId: string, kind: 'browser'): BrowserNodeData | null
  function visible(cardId: string, kind: 'note'): NoteNodeData | null
  function visible(cardId: string, kind: 'browser' | 'note'): CanvasNode | null {
    const here = canvas()
    const node = here?.nodes.find((one) => one.id === cardId)
    if (here === null || node === undefined || node.kind !== kind) return null
    return seen(node, here.roomCard) === kind ? node : null
  }

  /** The account that made a card: what it says, else this sandbox's own. */
  const creatorOf = (node: BrowserNodeData): string => node.createdBy ?? deps.owner() ?? ''
  /** Read from disk at each ask; any failure grants nobody. */
  const granteesOf = (cardId: string): readonly string[] => {
    try {
      return deps.grants?.of(cardId) ?? []
    } catch {
      return []
    }
  }
  const mayOperate = (node: BrowserNodeData, caller: CardCaller): boolean =>
    mayOperateBrowser({ caller, creator: creatorOf(node), grantees: granteesOf(node.id) })

  const cardOf = (node: CanvasNode, roomCard: string, caller: CardCaller): MemberCard | null => {
    const kind = seen(node, roomCard)
    if (kind === 'agent') return { kind, id: node.id, name: node.name, status: deps.cardStatus(node.id) }
    if (kind === 'browser' && node.kind === 'browser') {
      const tab = browserTabs(node).find((one) => one.id === node.activeTabId) ?? browserTabs(node)[0]
      const base = { kind, id: node.id, name: node.name, url: tab?.url ?? node.url, title: tab?.title ?? '', creator: creatorOf(node), operable: mayOperate(node, caller) }
      // Who else holds a grant is the owner's to know, not every member's.
      return caller.role === 'owner' ? { ...base, grantees: granteesOf(node.id) } : base
    }
    if (kind === 'note' && node.kind === 'note') return { kind, id: node.id, name: node.name, lines: linesOf(node.content), author: node.author ?? null }
    return null
  }

  /** The words a member may put in a note: within bounds, and never a secrets note's. */
  const wordsOf = (body: unknown, name: string, customName: string | null): string | CardAnswer => {
    const content = parseNoteWrite(body)
    if (content === null) return { status: 400, body: { error: 'A note is { content }, at most 200,000 characters.' } }
    if (!memberNoteAccess({ locked: false, name, customName, content }).ok) return { status: 400, body: { error: 'secrets', message: 'A note in a room holds no sealed slot.' } }
    return content
  }

  const browseAnswer = (outcome: BrowseOutcome | 'unavailable'): CardAnswer => {
    if (outcome === 'done') return { status: 200, body: { ok: true } }
    if (outcome === 'bad_address') return { status: 400, body: { error: 'bad_address' } }
    if (outcome === 'unavailable') return { status: 409, body: { error: 'browser_unavailable' } }
    return { status: 400, body: { error: 'bad_action' } }
  }

  const grantsBody = (node: BrowserNodeData): MemberGrants => ({ cardId: node.id, creator: creatorOf(node), grantees: granteesOf(node.id) })

  return {
    list: (caller) => {
      if (!reads.take(caller.username)) return BUSY
      const here = canvas()
      if (here === null) return { status: 200, body: { workspace: 'room', cards: [] } satisfies MemberCards }
      const cards = here.nodes
        .flatMap((node) => {
          const card = cardOf(node, here.roomCard, caller)
          return card === null ? [] : [card]
        })
        .sort((a, b) => ORDER[a.kind] - ORDER[b.kind])
      return { status: 200, body: { workspace: here.workspace, cards } satisfies MemberCards }
    },
    thumb: async (cardId, who) => {
      if (visible(cardId, 'browser') === null) return NOT_FOUND
      if (!thumbs.take(`${who} ${cardId}`)) return BUSY
      const frame = await deps.thumb(cardId).catch(() => null)
      if (frame === null || (frame.type !== 'image/png' && frame.type !== 'image/jpeg')) return { status: 404, body: { error: 'No picture yet' } }
      return { status: 200, body: { type: frame.type, data: frame.data.toString('base64'), version: frame.at } }
    },
    note: (cardId, who) => {
      const found = visible(cardId, 'note')
      if (found === null) return NOT_FOUND
      if (!reads.take(who)) return BUSY
      return { status: 200, body: noteBody(found) satisfies MemberNote }
    },
    writeNote: (cardId, caller, body) => {
      const found = visible(cardId, 'note')
      if (found === null || deps.writeNote === undefined) return NOT_FOUND
      const words = wordsOf(body, found.name, found.customName)
      if (typeof words !== 'string') return words
      if (!writes.take(caller.username)) return BUSY
      const written = deps.writeNote(found.id, words, caller.username)
      return written === null ? NOT_FOUND : { status: 200, body: noteBody(written) satisfies MemberNote }
    },
    newNote: (caller, body) => {
      const here = canvas()
      if (here === null || deps.createNote === undefined) return NOT_FOUND
      // A note, and nothing else: no browser, no terminal is made through here.
      if (typeof body !== 'object' || body === null || (body as { kind?: unknown }).kind !== 'note') return { status: 400, body: { error: 'Only a note is made here.' } }
      const words = wordsOf(body, '', null)
      if (typeof words !== 'string') return words
      if (!writes.take(caller.username)) return BUSY
      const made = deps.createNote(here.workspaceId, words, caller.username, here.roomCard)
      return made === null ? { status: 503, body: { error: 'The note could not be made.' } } : { status: 201, body: noteBody(made) satisfies MemberNote }
    },
    browse: async (cardId, caller, body) => {
      const found = visible(cardId, 'browser')
      if (found === null || deps.browse === undefined) return NOT_FOUND
      if (!mayOperate(found, caller)) return { status: 403, body: { error: 'not_granted' } }
      const action = parseMemberBrowse(body)
      if (action === null) return { status: 400, body: { error: 'bad_action' } }
      if (action.kind === 'navigate' && memberAddress(action.url) !== null) return { status: 400, body: { error: 'bad_address' } }
      if (!actions.take(caller.username)) return BUSY
      const outcome = await deps.browse(found, action).catch(() => 'unavailable' as const)
      return browseAnswer(outcome)
    },
    grants: (cardId, caller) => {
      if (caller.role !== 'owner') return OWNER_ONLY
      const found = visible(cardId, 'browser')
      return found === null ? NOT_FOUND : { status: 200, body: grantsBody(found) }
    },
    grant: (cardId, caller, body, members) => {
      if (caller.role !== 'owner') return OWNER_ONLY
      const found = visible(cardId, 'browser')
      if (found === null || deps.grants === undefined) return NOT_FOUND
      const asked = parseGrant(body)
      if (asked === null) return { status: 400, body: { error: 'A grant is { username, on }.' } }
      // A member of this room now, and never the card's own creator (who needs none).
      if (asked.on && (!members.includes(asked.username) || asked.username === creatorOf(found))) return { status: 400, body: { error: 'not_in_room' } }
      try {
        deps.grants.set(found.id, asked.username, asked.on)
      } catch (error) {
        console.error('[cookrew] room: a browser grant could not be kept:', error instanceof Error ? error.message : 'unknown')
        return { status: 503, body: { error: 'not_kept' } }
      }
      return { status: 200, body: grantsBody(found) }
    }
  }
}
