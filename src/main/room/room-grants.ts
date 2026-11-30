import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { PRIVATE_DIR_MODE, PRIVATE_FILE_MODE } from '../atomic-file'

/**
 * WHO MAY OPERATE A BROWSER CARD BESIDE ITS CREATOR (owner 2026-12-01): the
 * creator's grants, per card, kept where the sandbox keeps its room
 * (`~/.cookrew/room/browser-grants.json`: `{ "<cardId>": ["mira"] }`).
 *
 * A card id names one card on one canvas, and the room's door only ever looks
 * a card up in the room's own workspace (room-cards.ts), so a grant cannot
 * reach a card anywhere else. A grant gives operating only: seeing needs none,
 * and a member taken off the room's list is refused at the door whatever this
 * file still says.
 *
 * READ FROM DISK ON EVERY ASK, so a revoke is in force on the very next call.
 * A file missing, unreadable or malformed grants nobody (fail closed). A write
 * that fails throws: the caller says so, and nothing is granted.
 */

export const ROOM_GRANTS_FILE = 'browser-grants.json'
/** Members one card may be granted to: far past a room's size. */
const GRANTEES_MAX = 64
const CARD_ID = /^[A-Za-z0-9_-]{1,128}$/
const USERNAME = /^[A-Za-z0-9_.-]{1,64}$/

export interface RoomGrants {
  /** Who the creator granted this card to; [] for nobody. */
  of(cardId: string): readonly string[]
  /** Grant (on) or revoke (off) one member; who holds it after. Throws when it could not be kept. */
  set(cardId: string, username: string, on: boolean): readonly string[]
}

type Kept = Readonly<Record<string, readonly string[]>>

const readKept = (file: string): Kept => {
  try {
    const raw: unknown = JSON.parse(readFileSync(file, 'utf8'))
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return {}
    return Object.fromEntries(
      Object.entries(raw as Record<string, unknown>).flatMap(([cardId, names]) =>
        CARD_ID.test(cardId) && Array.isArray(names) ? [[cardId, names.filter((one): one is string => typeof one === 'string' && USERNAME.test(one))]] : []
      )
    )
  } catch {
    return {}
  }
}

const writeKept = (file: string, kept: Kept): void => {
  mkdirSync(path.dirname(file), { recursive: true, mode: PRIVATE_DIR_MODE })
  const next = `${file}.next`
  writeFileSync(next, JSON.stringify(kept), { mode: PRIVATE_FILE_MODE })
  renameSync(next, file)
}

export function createRoomGrants(deps: { readonly file: string }): RoomGrants {
  return {
    of: (cardId) => readKept(deps.file)[cardId] ?? [],
    set: (cardId, username, on) => {
      if (!CARD_ID.test(cardId) || !USERNAME.test(username)) throw new Error('A grant names a card and a member.')
      const kept = readKept(deps.file)
      const held = kept[cardId] ?? []
      const after = on ? [...new Set([...held, username])].slice(0, GRANTEES_MAX) : held.filter((one) => one !== username)
      const rest = Object.fromEntries(Object.entries(kept).filter(([id]) => id !== cardId))
      writeKept(deps.file, after.length > 0 ? { ...rest, [cardId]: after } : rest)
      return after
    }
  }
}
