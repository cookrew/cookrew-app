import type { RoomMessage } from '../../../shared/room'
import { roomNames, roomTimeline, type TimelineTurn } from '../../../shared/room-chat'
import type { StreamCheckpoint } from '../stream/stream-types'
import type { RowRoom } from '../TranscriptRow'

/**
 * A SHARED CARD'S ROOM, LAID ON ITS TRANSCRIPT'S ROWS: the stream's index has
 * every position's start and its marks (the `author` and `room` a room ask wrote), so a
 * chat line finds its place even in a row not loaded yet. The turns are read
 * from the card's own transcript, so the agent's room answers are drawn once,
 * from their turns.
 */
export function roomRowsOf(
  index: readonly StreamCheckpoint[],
  messages: readonly RoomMessage[],
  owner: string
): { readonly rows: ReadonlyMap<number, RowRoom>; readonly before: readonly RoomMessage[] } {
  const turns: TimelineTurn[] = index.map((entry) => ({
    identity: entry.ordinal,
    startedAt: entry.startedAt,
    promptHead: entry.promptHead,
    ...(entry.marks?.author !== undefined ? { author: entry.marks.author } : {}),
    ...(entry.marks?.room !== undefined ? { room: entry.marks.room } : {})
  }))
  const timeline = roomTimeline(turns, messages, { owner, transcript: true })
  const rows = new Map<number, RowRoom>()
  // Who a room turn's lines may name, for the splitter, when its messages are not loaded here.
  const names = roomNames(messages, owner)
  for (const turn of turns) {
    const facts = timeline.turns.get(turn.identity)
    rows.set(turn.identity, { ...(facts ? { facts } : {}), lines: timeline.after.get(turn.identity) ?? [], names })
  }
  return { rows, before: timeline.before }
}
