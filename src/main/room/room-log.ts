import { appendFileSync, closeSync, mkdirSync, openSync, readSync, renameSync, statSync } from 'node:fs'
import path from 'node:path'
import { PRIVATE_DIR_MODE, PRIVATE_FILE_MODE } from '../atomic-file'
import { parseRoomMessage, ROOM_PAGE_MAX, ROOM_TEXT_MAX, type RoomAuthor, type RoomMessage } from '../../shared/room'

/**
 * THE ROOM'S CHAT, ON THE SANDBOX'S DISK (S6): `~/.cookrew/room/chat.jsonl`,
 * one message a line, appended and never rewritten. Ids rise by one from the
 * last line read back, so `after=<id>` pages and the stream agree on order
 * across a restart. A torn last line (a crash mid-append) does not parse and
 * is skipped; the next id still rises past every id that did.
 *
 * A line may carry the room's work (room-work.ts): `thought` (a note recorded,
 * never an ask), `replyTo` (the message it answers) and `task` (a task's
 * snapshot at that event). Read back, each is kept only when well formed.
 */

export const ROOM_DIR_NAME = 'room'
export const ROOM_CHAT_FILE = 'chat.jsonl'

/** What a work message adds to a chat line (room-work.ts). */
export type RoomMessageExtras = Pick<RoomMessage, 'replyTo' | 'thought' | 'task'>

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
  append(author: RoomAuthor, text: string, extras?: RoomMessageExtras): RoomMessage
  /** Called with every message appended; the answer stops it. */
  subscribe(listener: (message: RoomMessage) => void): () => void
}

/**
 * BOUNDED, because guests write here. Memory holds the newest ROOM_KEPT_MAX
 * messages (a page or the agent's context never reaches further back); a
 * restart reads only the file's last ROOM_READ_BACK_BYTES, and past
 * ROOM_FILE_ROTATE_BYTES the file becomes `chat.jsonl.1` (one older copy).
 */
export const ROOM_KEPT_MAX = 2000
export const ROOM_READ_BACK_BYTES = 4 * 1024 * 1024
export const ROOM_FILE_ROTATE_BYTES = 32 * 1024 * 1024

const newest = <T>(list: readonly T[]): readonly T[] => (list.length > ROOM_KEPT_MAX ? list.slice(-ROOM_KEPT_MAX) : list)

function tailOf(file: string): string {
  const size = statSync(file).size
  const start = Math.max(0, size - ROOM_READ_BACK_BYTES)
  const buffer = Buffer.alloc(size - start)
  const fd = openSync(file, 'r')
  try {
    readSync(fd, buffer, 0, buffer.length, start)
  } finally {
    closeSync(fd)
  }
  const text = buffer.toString('utf8')
  // A tail cut mid-line starts after its first newline.
  return start === 0 ? text : text.slice(text.indexOf('\n') + 1)
}

function readBack(file: string | undefined): RoomMessage[] {
  if (file === undefined) return []
  let text: string
  try {
    text = tailOf(file)
  } catch {
    return []
  }
  return text.split('\n').flatMap((line): RoomMessage[] => {
    if (line.trim() === '') return []
    try {
      // Its work fields too, each kept only when well formed (shared/room.ts · parseRoomMessage).
      const message = parseRoomMessage(JSON.parse(line))
      return message ? [message] : []
    } catch {
      return []
    }
  })
}

export function createRoomLog(deps: RoomLogDeps = {}): RoomLog {
  const now = deps.now ?? Date.now
  // The older copy first: right after a rotation the live file is empty, and ids must still rise.
  let messages: readonly RoomMessage[] = newest(deps.file === undefined ? [] : [...readBack(`${deps.file}.1`), ...readBack(deps.file)])
  let lastId = messages.reduce((most, one) => Math.max(most, one.id), 0)
  let written = 0
  const rotateIfBig = (file: string): void => {
    // Asked every 256 appends: a stat per message would be waste.
    written += 1
    if (written % 256 !== 0) return
    try {
      if (statSync(file).size > ROOM_FILE_ROTATE_BYTES) renameSync(file, `${file}.1`)
    } catch (error) {
      console.error('The room log could not be rotated:', error instanceof Error ? error.message : 'unknown')
    }
  }
  let listeners: readonly ((message: RoomMessage) => void)[] = []
  if (deps.file !== undefined) mkdirSync(path.dirname(deps.file), { recursive: true, mode: PRIVATE_DIR_MODE })

  return {
    after: (after, limit = ROOM_PAGE_MAX) => {
      const most = Math.max(1, Math.min(ROOM_PAGE_MAX, Math.floor(limit)))
      return messages.filter((one) => one.id > after).slice(0, most)
    },
    latest: (count) => messages.slice(-Math.max(0, Math.floor(count))),
    append: (author, text, extras) => {
      const message: RoomMessage = {
        id: lastId + 1,
        at: now(),
        author: { username: author.username, role: author.role },
        text: text.slice(0, ROOM_TEXT_MAX),
        ...(extras?.replyTo !== undefined ? { replyTo: extras.replyTo } : {}),
        ...(extras?.thought === true ? { thought: true } : {}),
        ...(extras?.task !== undefined ? { task: extras.task } : {})
      }
      // On disk first: a message the file does not hold was never said.
      if (deps.file !== undefined) {
        appendFileSync(deps.file, `${JSON.stringify(message)}\n`, { mode: PRIVATE_FILE_MODE })
        rotateIfBig(deps.file)
      }
      lastId = message.id
      messages = newest([...messages, message])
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
