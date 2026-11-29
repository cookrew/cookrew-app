import { appendFileSync, mkdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { PRIVATE_DIR_MODE, PRIVATE_FILE_MODE } from '../atomic-file'
import { parseRoomMessage, ROOM_PAGE_MAX, ROOM_TEXT_MAX, type RoomAuthor, type RoomMessage } from '../../shared/room'

/**
 * THE ROOM'S CHAT, ON THE SANDBOX'S DISK (S6): `~/.cookrew/room/chat.jsonl`,
 * one message a line, appended and never rewritten. Ids rise by one from the
 * last line read back, so `after=<id>` pages and the stream agree on order
 * across a restart. A torn last line (a crash mid-append) does not parse and
 * is skipped; the next id still rises past every id that did.
 */

export const ROOM_DIR_NAME = 'room'
export const ROOM_CHAT_FILE = 'chat.jsonl'

export interface RoomLogDeps {
  /** The file; absent in a test that keeps the log in memory. */
  readonly file?: string
  readonly now?: () => number
}

export interface RoomLog {
  /** Messages with an id past `after`, oldest first, at most `limit`. */
  after(after: number, limit?: number): readonly RoomMessage[]
  /** The newest `count`, oldest first. */
  latest(count: number): readonly RoomMessage[]
  append(author: RoomAuthor, text: string): RoomMessage
  /** Called with every message appended; the answer stops it. */
  subscribe(listener: (message: RoomMessage) => void): () => void
}

function readBack(file: string | undefined): RoomMessage[] {
  if (file === undefined) return []
  let text: string
  try {
    text = readFileSync(file, 'utf8')
  } catch {
    return []
  }
  return text.split('\n').flatMap((line): RoomMessage[] => {
    if (line.trim() === '') return []
    try {
      const message = parseRoomMessage(JSON.parse(line))
      return message ? [message] : []
    } catch {
      return []
    }
  })
}

export function createRoomLog(deps: RoomLogDeps = {}): RoomLog {
  const now = deps.now ?? Date.now
  let messages: readonly RoomMessage[] = readBack(deps.file)
  let lastId = messages.reduce((most, one) => Math.max(most, one.id), 0)
  let listeners: readonly ((message: RoomMessage) => void)[] = []
  if (deps.file !== undefined) mkdirSync(path.dirname(deps.file), { recursive: true, mode: PRIVATE_DIR_MODE })

  return {
    after: (after, limit = ROOM_PAGE_MAX) => {
      const most = Math.max(1, Math.min(ROOM_PAGE_MAX, Math.floor(limit)))
      return messages.filter((one) => one.id > after).slice(0, most)
    },
    latest: (count) => messages.slice(-Math.max(0, Math.floor(count))),
    append: (author, text) => {
      const message: RoomMessage = { id: lastId + 1, at: now(), author: { username: author.username, role: author.role }, text: text.slice(0, ROOM_TEXT_MAX) }
      // On disk first: a message the file does not hold was never said.
      if (deps.file !== undefined) appendFileSync(deps.file, `${JSON.stringify(message)}\n`, { mode: PRIVATE_FILE_MODE })
      lastId = message.id
      messages = [...messages, message]
      for (const listener of listeners) {
        try {
          listener(message)
        } catch (error) {
          console.error('A room listener failed:', error instanceof Error ? error.message : 'unknown')
        }
      }
      return message
    },
    subscribe: (listener) => {
      listeners = [...listeners, listener]
      return () => {
        listeners = listeners.filter((one) => one !== listener)
      }
    }
  }
}
