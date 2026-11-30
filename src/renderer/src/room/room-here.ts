import { parseRoomHere, type RoomHere } from '../../../shared/rooms'
import { parseRoomMessage, type RoomMessage } from '../../../shared/room'

/**
 * WHAT THE SANDBOX SAYS OF ITS ROOM NOW (GET api/room), read the same on both
 * ends. A sandbox of the redesign answers RoomHere (shared/rooms.ts); one
 * built before it answers RoomInfo (shared/room.ts: `name`, members as
 * owner/guest, no presence). Both are read into one shape here, so a card or
 * a room view never asks which build the sandbox runs.
 */

export interface RoomNow {
  readonly here: RoomHere
  /** The newest message, for a card's one line; null when the sandbox does not say (or nothing was said). */
  readonly last: RoomMessage | null
}

type Row = Record<string, unknown>
const isRow = (value: unknown): value is Row => typeof value === 'object' && value !== null && !Array.isArray(value)

export function roomNowOf(raw: unknown): RoomNow | null {
  if (!isRow(raw)) return null
  // A sandbox before the redesign calls its members guests; the room calls them members.
  const members = Array.isArray(raw.members) ? raw.members.map((one) => (isRow(one) && one.role === 'guest' ? { ...one, role: 'member' } : one)) : raw.members
  const here = parseRoomHere({
    ...raw,
    id: typeof raw.id === 'string' && raw.id !== '' ? raw.id : 'room',
    workspace: typeof raw.workspace === 'string' && raw.workspace !== '' ? raw.workspace : raw.name,
    state: raw.state ?? 'open',
    members
  })
  if (here === null) return null
  return { here, last: parseRoomMessage(raw.last) }
}

/** One file of the workspace's diff: its path, lines added and taken away, and its own lines. */
export interface DiffFile {
  readonly path: string
  readonly added: number
  readonly removed: number
  readonly lines: readonly string[]
}

const HEADER = /^diff --git a\/(.+?) b\/(.+)$/

/** The diff as files, in the order it lists them. Lines before the first file header belong to none. */
export function diffFiles(text: string): DiffFile[] {
  const files: DiffFile[] = []
  let open: { path: string; added: number; removed: number; lines: string[] } | null = null
  const close = (): void => {
    if (open) files.push({ path: open.path, added: open.added, removed: open.removed, lines: open.lines })
  }
  for (const line of text.split('\n')) {
    const header = HEADER.exec(line)
    if (header) {
      close()
      open = { path: header[2], added: 0, removed: 0, lines: [line] }
      continue
    }
    if (open === null) continue
    open.lines.push(line)
    if (line.startsWith('+') && !line.startsWith('+++')) open.added += 1
    else if (line.startsWith('-') && !line.startsWith('---')) open.removed += 1
  }
  close()
  return files
}

/** "now", "2m", "3h", "4d": how long ago, the way a card says it. */
export function ageOf(at: number, now: number): string {
  const seconds = Math.max(0, Math.floor((now - at) / 1000))
  if (seconds < 60) return 'now'
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}m`
  const hours = Math.floor(minutes / 60)
  if (hours < 48) return `${hours}h`
  return `${Math.floor(hours / 24)}d`
}

/** "21 h", "40 min", "3 days": until the sandbox ends. */
export function untilOf(endsAt: number, now: number): string | null {
  const minutes = Math.floor((endsAt - now) / 60_000)
  if (endsAt <= 0 || minutes < 0) return null
  if (minutes < 60) return `${Math.max(1, minutes)} min`
  const hours = Math.floor(minutes / 60)
  if (hours < 48) return `${hours} h`
  return `${Math.floor(hours / 24)} days`
}
