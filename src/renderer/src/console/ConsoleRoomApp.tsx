import type { MemberRoomRow } from '../../../shared/room-chat'
import type { ConsoleParts } from './console-wiring'
import ConsoleMachine from './ConsoleMachine'

/**
 * A ROOM, AS ITS MEMBER SEES IT ON THE CONSOLE (owner 2026-12-10): the whole app,
 * exactly as ConsoleMachine.tsx draws one of the account's machines, for another
 * account's sandbox this account is a member of (room-canvas.ts says when).
 *
 * It is the machine view and nothing else: the room's line, the scope and the
 * leaving are ConsoleMachine's own, with `room` set. Kept as a module of its own
 * only so the shell can load the machine view and the room apart, in one chunk.
 */
export default function ConsoleRoomApp({ parts, row }: { parts: ConsoleParts; row: MemberRoomRow }): React.JSX.Element {
  return <ConsoleMachine machine={row.deviceId} parts={parts} room={row} />
}
