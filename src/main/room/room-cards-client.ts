import { chatErrorOf, type ChatAnswer } from '../../shared/room-chat'
import {
  MEMBER_NOTE_MAX,
  memberAddress,
  parseMemberBrowse,
  parseMemberCards,
  parseMemberGrants,
  parseMemberNote,
  parseMemberThumb,
  type MemberCards,
  type MemberGrants,
  type MemberNote,
  type MemberThumb
} from '../../shared/room-cards'
import type { RoomCallAnswer, RoomChat } from './room-chat'

/**
 * A ROOM'S CARDS, FROM THIS DESKTOP (Room UX v5 §3; owner 2026-12-01): a
 * member's view of another account's sandbox reads its cards, notes and
 * browser pictures here, writes notes, and operates a browser its creator let
 * them use; the owner sets who may (grant). All through the same room line as
 * its chat (room-chat.ts · reach: a guest pass and this device's key for a
 * member, the machine call line for the owner). The renderer names a sandbox by
 * device id and a card by its id; every argument is checked here first, and an
 * action or address the sandbox would refuse is never sent.
 */

export interface RoomCardsClient {
  cards(deviceId: unknown): Promise<ChatAnswer<MemberCards>>
  thumb(deviceId: unknown, cardId: unknown): Promise<ChatAnswer<MemberThumb | null>>
  note(deviceId: unknown, cardId: unknown): Promise<ChatAnswer<MemberNote>>
  writeNote(deviceId: unknown, cardId: unknown, content: unknown): Promise<ChatAnswer<MemberNote>>
  newNote(deviceId: unknown, content: unknown): Promise<ChatAnswer<MemberNote>>
  browse(deviceId: unknown, cardId: unknown, action: unknown): Promise<ChatAnswer<true>>
  /** The owner's: grant (on) or revoke (off) one member's use of a browser card. */
  grant(deviceId: unknown, cardId: unknown, username: unknown, on: unknown): Promise<ChatAnswer<MemberGrants>>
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
    note: async (deviceId, cardId) => {
      const device = plain(deviceId, DEVICE_ID)
      const card = plain(cardId, CARD_ID)
      if (device === null || card === null) return { ok: false, error: 'no_room' }
      return answered(await chat.reach(device, 'GET', route(card, 'note')), parseMemberNote)
    },
    writeNote: async (deviceId, cardId, content) => {
      const device = plain(deviceId, DEVICE_ID)
      const card = plain(cardId, CARD_ID)
      if (device === null || card === null) return { ok: false, error: 'no_room' }
      if (typeof content !== 'string' || content.length > MEMBER_NOTE_MAX) return { ok: false, error: 'bad_text' }
      return answered(await chat.reach(device, 'POST', route(card, 'note'), { content }), parseMemberNote)
    },
    newNote: async (deviceId, content) => {
      const device = plain(deviceId, DEVICE_ID)
      if (device === null) return { ok: false, error: 'no_room' }
      if (typeof content !== 'string' || content.length > MEMBER_NOTE_MAX) return { ok: false, error: 'bad_text' }
      const answer = await chat.reach(device, 'POST', 'api/room/cards', { kind: 'note', content })
      // Made is a 201.
      return answered(answer?.status === 201 ? { ...answer, status: 200 } : answer, parseMemberNote)
    },
    browse: async (deviceId, cardId, action) => {
      const device = plain(deviceId, DEVICE_ID)
      const card = plain(cardId, CARD_ID)
      if (device === null || card === null) return { ok: false, error: 'no_room' }
      const read = parseMemberBrowse(action)
      if (read === null) return { ok: false, error: 'bad_text' }
      if (read.kind === 'navigate' && memberAddress(read.url) !== null) return { ok: false, error: 'bad_address' }
      return answered(await chat.reach(device, 'POST', route(card, 'browse'), { ...read }), () => true as const)
    },
    grant: async (deviceId, cardId, username, on) => {
      const device = plain(deviceId, DEVICE_ID)
      const card = plain(cardId, CARD_ID)
      if (device === null || card === null) return { ok: false, error: 'no_room' }
      if (typeof username !== 'string' || typeof on !== 'boolean') return { ok: false, error: 'bad_text' }
      return answered(await chat.reach(device, 'POST', route(card, 'grants'), { username, on }), parseMemberGrants)
    }
  }
}

/** The cards' IPC, beside the room's (the owner's window only: index.ts wraps every handler in ownerOnly). */
export function registerRoomCardsIpc(handle: (channel: string, handler: (...args: unknown[]) => unknown) => void, cards: RoomCardsClient): void {
  handle('chat:cards', (deviceId) => cards.cards(deviceId))
  handle('chat:card-thumb', (deviceId, cardId) => cards.thumb(deviceId, cardId))
  handle('chat:card-note', (deviceId, cardId) => cards.note(deviceId, cardId))
  handle('chat:card-note-write', (deviceId, cardId, content) => cards.writeNote(deviceId, cardId, content))
  handle('chat:card-note-new', (deviceId, content) => cards.newNote(deviceId, content))
  handle('chat:card-browse', (deviceId, cardId, action) => cards.browse(deviceId, cardId, action))
  handle('chat:card-grant', (deviceId, cardId, username, on) => cards.grant(deviceId, cardId, username, on))
}
