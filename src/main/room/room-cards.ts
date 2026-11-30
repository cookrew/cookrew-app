import { FixedWindowLimiter } from '../../shared/fixed-window-limiter'
import { browserTabs, type BrowserNodeData, type CanvasNode, type NoteNodeData } from '../../shared/model'
import { memberCardKind, memberMaySee, type CardKind } from '../../shared/room-chat'
import { memberBrowserAccess, memberNoteAccess, type BrowserCardFacts, type MemberCard, type MemberCards, type MemberNote } from '../../shared/room-cards'

/**
 * THE CARDS A ROOM'S MEMBER MAY SEE ON THIS SANDBOX (Room UX v5 §3, narrowed by
 * the security reviews of c007389c, c0718e8c and 3cd47226): the room's agent
 * (its CHAT is the room, served by routes.ts), a note the owner opened to
 * members (read only; never locked, never a secrets note), and the picture of
 * a browser card the owner opened (shared/room-cards.ts · memberNoteAccess,
 * memberBrowserAccess). Nothing is written or driven by a member here.
 *
 * STRICTLY BY ID, IN ONE WORKSPACE. A card is the node with that id on the room
 * agent's own canvas, nothing else: no name is ever resolved, so a card of the
 * same name in another workspace is never reached, and a card of another
 * workspace, a terminal, or a browser the owner did not open reads "not
 * found", the same as a card that does not exist.
 *
 * Nothing here reads a file, a terminal or a setting, and nothing here
 * changes a card.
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
  /**
   * What the sandbox knows of a browser card beyond its tabs: did the owner open
   * it to members IN THIS WORKSPACE (a grant names the workspace it was given
   * in, as a note's does), and does its browser hold logins. Absent: nobody
   * opened any, and nothing is known of logins (every browser stays closed).
   */
  readonly browserFacts?: (card: BrowserNodeData, workspaceId: string) => Pick<BrowserCardFacts, 'granted' | 'credentials'>
  /**
   * Did the owner open this note, in this workspace, to members? Absent:
   * nobody opened any (every note stays closed to members). A grant is asked
   * with the workspace the room is in now, so a share that moves the room
   * opens none of the new workspace's notes.
   */
  readonly noteGranted?: (note: NoteNodeData, workspaceId: string) => boolean
  /** A browser card's picture, as held (never a capture started for a member). */
  readonly thumb: (browserId: string) => Promise<ThumbLike | null>
  readonly now?: () => number
}

export interface CardAnswer {
  readonly status: number
  readonly body: unknown
}

export interface RoomCards {
  list(who: string): CardAnswer
  thumb(cardId: string, who: string): Promise<CardAnswer>
  note(cardId: string, who: string): CardAnswer
}

/** Reads one member may make in a minute: the list and notes together (the window reads the list every 10 s). */
export const CARD_READS_PER_MIN = 60
/** Pictures one member may ask for, of one card, in a minute (the window asks every 4 s). */
export const THUMBS_PER_MIN = 20

const NOT_FOUND: CardAnswer = { status: 404, body: { error: 'Not found' } }
const BUSY: CardAnswer = { status: 429, body: { error: 'Too many requests. Wait a minute.' } }
const ORDER: Record<CardKind, number> = { agent: 0, browser: 1, note: 2, terminal: 3 }

export function createRoomCards(deps: RoomCardsDeps): RoomCards {
  const now = deps.now ?? Date.now
  const reads = new FixedWindowLimiter(CARD_READS_PER_MIN, 60_000, now)
  const thumbs = new FixedWindowLimiter(THUMBS_PER_MIN, 60_000, now)

  /** The room's canvas: the room agent's own workspace, and null before the room has an agent. */
  const canvas = (): { readonly roomCard: string; readonly workspaceId: string; readonly workspace: string; readonly nodes: readonly CanvasNode[] } | null => {
    const roomCard = deps.roomCard()
    if (roomCard === null) return null
    const found = deps.canvasOf(roomCard)
    return found === null ? null : { roomCard, ...found }
  }

  /** May a member see this browser card? Every fact not known is a no (shared/room-cards.ts). */
  const browserOpen = (node: BrowserNodeData, workspaceId: string): boolean => {
    let facts: Pick<BrowserCardFacts, 'granted' | 'credentials'>
    try {
      facts = deps.browserFacts?.(node, workspaceId) ?? { granted: false, credentials: 'unknown' }
    } catch {
      return false
    }
    return memberBrowserAccess({ urls: browserTabs(node).map((tab) => tab.url), granted: facts.granted, credentials: facts.credentials }).ok
  }

  /** May a member read this note? Opened in this workspace, not locked, no secrets note; any doubt is a no. */
  const noteOpen = (node: NoteNodeData, workspaceId: string): boolean => {
    let granted = false
    try {
      granted = deps.noteGranted?.(node, workspaceId) === true
    } catch {
      return false
    }
    return memberNoteAccess({ granted, locked: node.locked, name: node.name, customName: node.customName, content: node.content }).ok
  }

  /** May a member see this card at all, as what kind? Null: not at all. */
  const seen = (node: CanvasNode, roomCard: string, workspaceId: string): CardKind | null => {
    const kind = memberCardKind(node, roomCard)
    if (!memberMaySee(kind)) return null
    if (node.kind === 'browser' && !browserOpen(node, workspaceId)) return null
    if (node.kind === 'note' && !noteOpen(node, workspaceId)) return null
    return kind
  }

  /** The card with this id on the room's canvas, if a member may see it as this kind. */
  function visible(cardId: string, kind: 'browser'): BrowserNodeData | null
  function visible(cardId: string, kind: 'note'): NoteNodeData | null
  function visible(cardId: string, kind: 'browser' | 'note'): CanvasNode | null {
    const here = canvas()
    const node = here?.nodes.find((one) => one.id === cardId)
    if (here === null || node === undefined || node.kind !== kind) return null
    return seen(node, here.roomCard, here.workspaceId) === kind ? node : null
  }

  const cardOf = (node: CanvasNode, roomCard: string, workspaceId: string): MemberCard | null => {
    const kind = seen(node, roomCard, workspaceId)
    if (kind === 'agent') return { kind, id: node.id, name: node.name, status: deps.cardStatus(node.id) }
    if (kind === 'browser' && node.kind === 'browser') {
      const tab = browserTabs(node).find((one) => one.id === node.activeTabId) ?? browserTabs(node)[0]
      return { kind, id: node.id, name: node.name, url: tab?.url ?? node.url, title: tab?.title ?? '' }
    }
    if (kind === 'note' && node.kind === 'note') return { kind, id: node.id, name: node.name, lines: node.content === '' ? 0 : node.content.split('\n').length }
    return null
  }

  return {
    list: (who) => {
      if (!reads.take(who)) return BUSY
      const here = canvas()
      if (here === null) return { status: 200, body: { workspace: 'room', cards: [] } satisfies MemberCards }
      const cards = here.nodes
        .flatMap((node) => {
          const card = cardOf(node, here.roomCard, here.workspaceId)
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
      return { status: 200, body: { id: found.id, name: found.name, content: found.content } satisfies MemberNote }
    }
  }
}
