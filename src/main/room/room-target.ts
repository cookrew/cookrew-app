import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { PRIVATE_DIR_MODE, PRIVATE_FILE_MODE } from '../atomic-file'

/**
 * WHICH AGENT THE ROOM TALKS TO (found end to end 2026-11-29). A workspace
 * shared into the sandbox (sandbox-share/sink.ts) is what the room's members
 * came to work on, so its card and folder become the room's: the newest
 * share wins. Before any share, the room keeps the boot's own card and folder.
 * One small private file, `~/.cookrew/room/target.json`, written whole.
 */

export interface RoomTarget {
  readonly cardId: string
  readonly dir: string
}

export const ROOM_TARGET_FILE = 'target.json'

const isTarget = (raw: unknown): raw is RoomTarget =>
  typeof raw === 'object' &&
  raw !== null &&
  typeof (raw as RoomTarget).cardId === 'string' &&
  /^[A-Za-z0-9_-]{1,128}$/.test((raw as RoomTarget).cardId) &&
  typeof (raw as RoomTarget).dir === 'string' &&
  path.isAbsolute((raw as RoomTarget).dir)

export function readRoomTarget(file: string): RoomTarget | null {
  try {
    const raw: unknown = JSON.parse(readFileSync(file, 'utf8'))
    return isTarget(raw) ? { cardId: raw.cardId, dir: raw.dir } : null
  } catch {
    return null
  }
}

export function writeRoomTarget(file: string, target: RoomTarget): void {
  if (!isTarget(target)) throw new Error('not a room target')
  mkdirSync(path.dirname(file), { recursive: true, mode: PRIVATE_DIR_MODE })
  const next = `${file}.next`
  writeFileSync(next, JSON.stringify({ cardId: target.cardId, dir: target.dir }), { mode: PRIVATE_FILE_MODE })
  renameSync(next, file)
}

/** The room's card and folder now: the newest share's while its card exists, else the boot's. */
export function roomTargetNow(input: {
  readonly target: RoomTarget | null
  readonly cardExists: (cardId: string) => boolean
  readonly boot: { readonly cardId: string | null; readonly dir: string }
}): { readonly cardId: string | null; readonly dir: string } {
  const { target, boot } = input
  return target !== null && input.cardExists(target.cardId) ? target : boot
}
