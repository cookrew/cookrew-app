import { chatErrorOf, type ChatAnswer } from '../../shared/room-chat'
import {
  BROWSER_VERBS,
  memberNoteBody,
  memberPoint,
  memberTyping,
  memberUrl,
  parseMemberCards,
  parseMemberNote,
  parseMemberThumb,
  type BrowserVerb,
  type MemberCards,
  type MemberNote,
  type MemberThumb
} from '../../shared/room-cards'
import type { RoomCallAnswer, RoomChat } from './room-chat'

/**
 * A ROOM'S CARDS, FROM THIS DESKTOP (Room UX v5 §3): the member's view of
 * another account's sandbox reads its cards and uses its browsers and notes
 * here, through the same room line as its chat (room-chat.ts · reach: a guest
 * pass and this device's key for a member, the machine call line for the
 * owner). The renderer names a sandbox by device id and a card by its id, and
 * is answered cards, pictures and notes; every argument is checked here first.
 */

export interface RoomCardsClient {
  cards(deviceId: unknown): Promise<ChatAnswer<MemberCards>>
  thumb(deviceId: unknown, cardId: unknown): Promise<ChatAnswer<MemberThumb | null>>
  browse(deviceId: unknown, cardId: unknown, verb: unknown, input: unknown): Promise<ChatAnswer<true>>
  note(deviceId: unknown, cardId: unknown): Promise<ChatAnswer<MemberNote>>
  writeNote(deviceId: unknown, cardId: unknown, content: unknown): Promise<ChatAnswer<MemberNote>>
}

const DEVICE_ID = /^[A-Za-z0-9_-]{1,128}$/
const CARD_ID = /^[A-Za-z0-9_-]{1,128}$/
const plain = (value: unknown, pattern: RegExp): string | null => (typeof value === 'string' && pattern.test(value) ? value : null)

/** The sandbox's own words for a refusal, when it gave a sentence a person can read. */
const refusal = (answer: RoomCallAnswer): string | null => {
  const said = typeof answer.body === 'object' && answer.body !== null ? (answer.body as { error?: unknown }).error : undefined
  return typeof said === 'string' && said.length <= 160 && /^[A-Z]/.test(said) ? said : null
}

/** A ChatAnswer from what the sandbox said; `parse` reads a 200. */
function answered<T>(answer: RoomCallAnswer | null, parse: (body: unknown) => T | null): ChatAnswer<T> {
  if (answer === null) return { ok: false, error: 'removed' }
  if (answer.status === 200) {
    const value = parse(answer.body)
    return value === null ? { ok: false, error: 'failed' } : { ok: true, value }
  }
  return { ok: false, error: chatErrorOf(answer.status, answer.body) }
}

export function createRoomCardsClient(chat: Pick<RoomChat, 'reach'>): RoomCardsClient {
  const route = (cardId: string, tail: string): string => `api/room/cards/${cardId}/${tail}`
  return {
    cards: async (deviceId) => {
      const device = plain(deviceId, DEVICE_ID)
      if (device === null) return { ok: false, error: 'no_room' }
      return answered(await chat.reach(device, 'GET', 'api/room/cards'), parseMemberCards)
    },
    thumb: async (deviceId, cardId) => {
      const device = plain(deviceId, DEVICE_ID)
      const card = plain(cardId, CARD_ID)
      if (device === null || card === null) return { ok: false, error: 'no_room' }
      const answer = await chat.reach(device, 'GET', route(card, 'thumb'))
      // No picture yet is no failure: the page is still opening.
      if (answer?.status === 404 && refusal(answer) === 'No picture yet') return { ok: true, value: null }
      return answered(answer, parseMemberThumb)
    },
    browse: async (deviceId, cardId, verb, input) => {
      const device = plain(deviceId, DEVICE_ID)
      const card = plain(cardId, CARD_ID)
      if (device === null || card === null || !BROWSER_VERBS.includes(verb as BrowserVerb)) return { ok: false, error: 'bad_text' }
      const body =
        verb === 'navigate'
          ? (() => {
              const url = memberUrl(input)
              return url === null ? null : { url }
            })()
          : verb === 'click'
            ? memberPoint(input)
            : memberTyping(input)
      if (body === null) return { ok: false, error: 'bad_text' }
      const answer = await chat.reach(device, 'POST', route(card, verb as BrowserVerb), { ...body })
      return answered(answer, () => true as const)
    },
    note: async (deviceId, cardId) => {
      const device = plain(deviceId, DEVICE_ID)
      const card = plain(cardId, CARD_ID)
      if (device === null || card === null) return { ok: false, error: 'no_room' }
      return answered(await chat.reach(device, 'GET', route(card, 'note')), parseMemberNote)
    },
    writeNote: async (deviceId, cardId, content) => {
      const device = plain(deviceId, DEVICE_ID)
      const card = plain(cardId, CARD_ID)
      const body = memberNoteBody({ content })
      if (device === null || card === null) return { ok: false, error: 'no_room' }
      if (body === null) return { ok: false, error: 'bad_text' }
      return answered(await chat.reach(device, 'POST', route(card, 'note'), { content: body }), parseMemberNote)
    }
  }
}

/** The cards' IPC, beside the room's (the owner's window only: index.ts wraps every handler in ownerOnly). */
export function registerRoomCardsIpc(handle: (channel: string, handler: (...args: unknown[]) => unknown) => void, cards: RoomCardsClient): void {
  handle('chat:cards', (deviceId) => cards.cards(deviceId))
  handle('chat:card-thumb', (deviceId, cardId) => cards.thumb(deviceId, cardId))
  handle('chat:card-browse', (deviceId, cardId, verb, input) => cards.browse(deviceId, cardId, verb, input))
  handle('chat:card-note', (deviceId, cardId) => cards.note(deviceId, cardId))
  handle('chat:card-note-write', (deviceId, cardId, content) => cards.writeNote(deviceId, cardId, content))
}
