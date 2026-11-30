import { FixedWindowLimiter } from '../../shared/fixed-window-limiter'
import { activeBrowserTab, type BrowserNodeData, type CanvasNode, type NoteNodeData } from '../../shared/model'
import { memberCardKind, memberMaySee, type CardKind } from '../../shared/room-chat'
import { memberNoteBody, memberPoint, memberTyping, memberUrl, type MemberCard, type MemberCards, type MemberNote } from '../../shared/room-cards'

/**
 * THE CARDS A ROOM'S MEMBER MAY USE ON THIS SANDBOX (Room UX v5 §3): the
 * room's agent (its CHAT is the room, served by routes.ts), and the browser
 * and note cards on the same canvas. Every card is looked up in the room
 * agent's own workspace and asked of memberMaySee before anything is read or
 * done: a terminal, or a card of any other workspace, is "not found", the same
 * as a card that does not exist.
 *
 * A browser is driven the way the room's agent drives one (`cookrew browser
 * <verb> "<card>"` through index.ts · browserCommand, with the agent as the
 * caller): go to a web address, press a point of the picture, type into what
 * has focus. A note is written as the owner's own edit writes it. Nothing here
 * reads a file, a terminal or a setting.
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
  /** The workspace that holds a card: its name and its cards; null when none does. */
  readonly canvasOf: (cardId: string) => { readonly workspace: string; readonly nodes: readonly CanvasNode[] } | null
  readonly cardStatus: (cardId: string) => string
  /** A browser card's picture: asked for (asking is what makes one), then read. */
  readonly thumb: (browserId: string) => Promise<ThumbLike | null>
  /** One browser verb, as `cookrew browser` runs it for `callerCardId`; its output. */
  readonly browse: (args: readonly string[], callerCardId: string) => Promise<string>
  /** A note's new body, as the owner's own edit writes it; the note after, or null. */
  readonly writeNote: (noteId: string, content: string) => { readonly name: string; readonly content: string } | null
  readonly now?: () => number
}

export interface CardAnswer {
  readonly status: number
  readonly body: unknown
}

export interface RoomCards {
  list(): CardAnswer
  thumb(cardId: string): Promise<CardAnswer>
  navigate(cardId: string, body: unknown, who: string): Promise<CardAnswer>
  click(cardId: string, body: unknown, who: string): Promise<CardAnswer>
  type(cardId: string, body: unknown, who: string): Promise<CardAnswer>
  note(cardId: string): CardAnswer
  writeNote(cardId: string, body: unknown, who: string): CardAnswer
}

/** Acts one member may take on the cards in a minute: presses, typing, addresses and note writes together. */
export const CARD_ACTS_PER_MIN = 90

const NOT_FOUND: CardAnswer = { status: 404, body: { error: 'Not found' } }
const BUSY: CardAnswer = { status: 429, body: { error: 'Too many actions. Wait a minute.' } }
const VIEWPORT = /^(\d{1,5})x(\d{1,5})$/

const ORDER: Record<CardKind, number> = { agent: 0, browser: 1, note: 2, terminal: 3 }

export function createRoomCards(deps: RoomCardsDeps): RoomCards {
  const limiter = new FixedWindowLimiter(CARD_ACTS_PER_MIN, 60_000, deps.now ?? Date.now)

  /** The room's canvas, as a member may meet it: null before the room has an agent. */
  const canvas = (): { readonly roomCard: string; readonly workspace: string; readonly nodes: readonly CanvasNode[] } | null => {
    const roomCard = deps.roomCard()
    if (roomCard === null) return null
    const found = deps.canvasOf(roomCard)
    return found === null ? null : { roomCard, ...found }
  }

  /** A card of the room's canvas a member may use, of the kind asked; null for anything else. */
  function visible(cardId: string, kind: 'browser'): { node: BrowserNodeData; roomCard: string; nodes: readonly CanvasNode[] } | null
  function visible(cardId: string, kind: 'note'): { node: NoteNodeData; roomCard: string; nodes: readonly CanvasNode[] } | null
  function visible(cardId: string, kind: 'browser' | 'note'): { node: CanvasNode; roomCard: string; nodes: readonly CanvasNode[] } | null {
    const here = canvas()
    const node = here?.nodes.find((one) => one.id === cardId)
    if (here === null || node === undefined) return null
    const seen = memberCardKind(node, here.roomCard)
    return seen === kind && memberMaySee(seen) ? { node, roomCard: here.roomCard, nodes: here.nodes } : null
  }

  const cardOf = (node: CanvasNode, roomCard: string): MemberCard | null => {
    const kind = memberCardKind(node, roomCard)
    if (!memberMaySee(kind)) return null
    if (kind === 'agent') return { kind, id: node.id, name: node.name, status: deps.cardStatus(node.id) }
    if (node.kind === 'browser') {
      const tab = activeBrowserTab(node)
      return { kind: 'browser', id: node.id, name: node.name, url: tab?.url ?? node.url, title: tab?.title ?? '' }
    }
    if (node.kind === 'note') return { kind: 'note', id: node.id, name: node.name, lines: node.content === '' ? 0 : node.content.split('\n').length }
    return null
  }

  /**
   * A browser verb on a card a member may use. The card is named to the engine,
   * so a name two browsers of the canvas share is refused rather than guessed.
   */
  const drive = async (cardId: string, who: string, run: (name: string, roomCard: string) => Promise<CardAnswer>): Promise<CardAnswer> => {
    const found = visible(cardId, 'browser')
    if (found === null) return NOT_FOUND
    const name = found.node.name
    const twins = found.nodes.filter((one) => one.kind === 'browser' && one.name.toLowerCase() === name.toLowerCase())
    if (twins.length !== 1) return { status: 409, body: { error: 'Two browsers here share that name. Ask the owner to rename one.' } }
    if (!limiter.take(who)) return BUSY
    return run(name, found.roomCard)
  }

  const attempt = async (work: () => Promise<unknown>, failed: string): Promise<CardAnswer> => {
    try {
      await work()
      return { status: 200, body: { ok: true } }
    } catch {
      // The engine's own words may name the sandbox's workspaces and paths: a member is told what failed, not why.
      return { status: 409, body: { error: failed } }
    }
  }

  return {
    list: () => {
      const here = canvas()
      if (here === null) return { status: 200, body: { workspace: 'room', cards: [] } satisfies MemberCards }
      const cards = here.nodes
        .flatMap((node) => {
          const card = cardOf(node, here.roomCard)
          return card === null ? [] : [card]
        })
        .sort((a, b) => ORDER[a.kind] - ORDER[b.kind])
      return { status: 200, body: { workspace: here.workspace, cards } satisfies MemberCards }
    },
    thumb: async (cardId) => {
      if (visible(cardId, 'browser') === null) return NOT_FOUND
      const frame = await deps.thumb(cardId).catch(() => null)
      if (frame === null || (frame.type !== 'image/png' && frame.type !== 'image/jpeg')) return { status: 404, body: { error: 'No picture yet' } }
      return { status: 200, body: { type: frame.type, data: frame.data.toString('base64'), version: frame.at } }
    },
    navigate: (cardId, body, who) => {
      const url = memberUrl(typeof body === 'object' && body !== null ? (body as { url?: unknown }).url : undefined)
      if (url === null) return Promise.resolve({ status: 400, body: { error: 'A web address (http or https) is needed.' } })
      return drive(cardId, who, (name, roomCard) => attempt(() => deps.browse(['navigate', name, url], roomCard), 'That page could not be opened.'))
    },
    click: (cardId, body, who) => {
      const point = memberPoint(body)
      if (point === null) return Promise.resolve({ status: 400, body: { error: 'A point on the page is needed.' } })
      return drive(cardId, who, (name, roomCard) =>
        attempt(async () => {
          // The picture is the page's viewport: the point is placed in the page's own pixels.
          const size = VIEWPORT.exec(String(await deps.browse(['evaluate', name, '[innerWidth, innerHeight].join("x")'], roomCard)).trim())
          if (size === null) throw new Error('no viewport')
          const x = Math.min(Number(size[1]) - 1, Math.round(point.fx * Number(size[1])))
          const y = Math.min(Number(size[2]) - 1, Math.round(point.fy * Number(size[2])))
          await deps.browse(['click', name, `${Math.max(0, x)},${Math.max(0, y)}`], roomCard)
        }, 'Nothing there could be pressed.')
      )
    },
    type: (cardId, body, who) => {
      const typing = memberTyping(body)
      if (typing === null) return Promise.resolve({ status: 400, body: { error: 'Something to type is needed.' } })
      return drive(cardId, who, (name, roomCard) =>
        attempt(async () => {
          if (typing.text !== '') await deps.browse(['type', name, typing.text], roomCard)
          if (typing.enter) await deps.browse(['key', name, 'Enter'], roomCard)
        }, 'Nothing on the page is taking typing. Press a field first.')
      )
    },
    note: (cardId) => {
      const found = visible(cardId, 'note')
      if (found === null) return NOT_FOUND
      return { status: 200, body: { id: found.node.id, name: found.node.name, content: found.node.content } satisfies MemberNote }
    },
    writeNote: (cardId, body, who) => {
      const found = visible(cardId, 'note')
      if (found === null) return NOT_FOUND
      const content = memberNoteBody(body)
      if (content === null) return { status: 400, body: { error: 'The note could not be read.' } }
      if (found.node.locked) return { status: 409, body: { error: 'This note is locked.' } }
      if (!limiter.take(who)) return BUSY
      const written = deps.writeNote(cardId, content)
      if (written === null) return NOT_FOUND
      return { status: 200, body: { id: cardId, name: written.name, content: written.content } satisfies MemberNote }
    }
  }
}
