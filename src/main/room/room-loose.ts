import type http from 'node:http'
import { respondJson } from '../mobile-http'
import type { LooseDoor } from '../loose-words'
import { answerMenuRequest, parseMenuRequest } from '../menu-answer'
import type { StopAnswer } from '../stop-turn'
import type { RoomService } from './room-service'

/**
 * THE ACTIVE BOARD'S WAITING WORDS, SHARED BY THE ROOM (owner 2026-12-20: 「我在active视图发的消息，
 * 其他被邀请用户收不到」). On a sandbox the owner's no-@ words wait in its pile (main/loose-words.ts),
 * read and written through /api/loose — a route no member may reach. A member reaches the same pile
 * through the room's own message routes, which the guest table already opens (shared/room-guest-routes.ts),
 * so nothing between them (relay, registry) has to learn a new route:
 *
 *   GET  /api/room/messages?loose=1                       { loose, taken }  the room workspace's pile
 *   POST /api/room/messages {loose:'add', text}           { word }          said as the caller
 *   POST /api/room/messages {loose:'drop', id}            { ok }            a member: their own words only
 *   POST /api/room/messages {loose:'take', terminalId, text}                an @ takes the pile in
 *
 *   POST /api/room/messages {loose:'menu', terminalId, answer, label}   an agent's question answered (L446)
 *   POST /api/room/messages {loose:'stop', terminalId}                  a running turn stopped (L446)
 *
 * Who said it is the door's answer (the caller's user id), never the body's. A member's take asks an
 * agent, so it stands under the same switch as a member's @agent (room-collab.ts), and only an agent
 * of the room's own workspace takes it.
 */

/** The pile and the workspace it is the room's for. */
export interface RoomLoose {
  readonly door: LooseDoor
  readonly workspaceId: () => string | null
  /** Stop a running turn, and what became of it (stop-turn.ts); absent: stop is refused. */
  readonly stop?: (terminalId: string) => Promise<StopAnswer>
}

type LooseCaller = { readonly role: 'owner' | 'guest'; readonly username: string }

/** Is this read the room's pile rather than its chat? */
export const isLooseRead = (url: URL): boolean => url.searchParams.get('loose') === '1'

/** The body's waiting-words op, or null when the body is a chat line. */
export function looseOp(body: unknown): string | null {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return null
  const op = (body as { loose?: unknown }).loose
  return typeof op === 'string' ? op : null
}

function roomWorkspace(response: http.ServerResponse, loose: RoomLoose | null | undefined): string | null {
  const workspace = loose?.workspaceId() ?? null
  if (!loose || workspace === null) {
    respondJson(response, 404, { error: 'no_room_workspace' })
    return null
  }
  return workspace
}

/** GET /api/room/messages?loose=1: the words waiting on the room's Active board. */
export function looseRead(response: http.ServerResponse, loose: RoomLoose | null | undefined): void {
  const workspace = roomWorkspace(response, loose)
  if (workspace === null || !loose) return
  respondJson(response, 200, loose.door.list(workspace))
}

interface LooseBody {
  readonly loose?: unknown
  readonly text?: unknown
  readonly id?: unknown
  readonly terminalId?: unknown
  readonly answer?: unknown
  readonly label?: unknown
}

/** POST /api/room/messages with a `loose` op: a word added, taken back, or taken in by an @. */
export async function looseWrite(
  response: http.ServerResponse,
  room: RoomService,
  caller: LooseCaller,
  body: LooseBody,
  loose: RoomLoose | null | undefined
): Promise<void> {
  const workspace = roomWorkspace(response, loose)
  if (workspace === null || !loose) return
  try {
    if (body.loose === 'drop') {
      dropWord(response, loose.door, workspace, caller, body.id)
      return
    }
    if (body.loose === 'menu' || body.loose === 'stop') {
      await turnAct(response, room, loose, workspace, caller, body)
      return
    }
    if (body.loose !== 'add' && body.loose !== 'take') {
      respondJson(response, 400, { error: 'unknown_loose_op' })
      return
    }
    if (typeof body.text !== 'string' || !body.text.trim()) {
      respondJson(response, 400, { error: 'Nothing to say' })
      return
    }
    if (body.loose === 'take' && !(await mayTake(response, room, loose.door, workspace, caller, body.terminalId))) return
    if (!room.admitPost({ username: caller.username, role: caller.role })) {
      respondJson(response, 429, { error: 'Too many messages. Wait a minute.' })
      return
    }
    if (body.loose === 'add') {
      respondJson(response, 201, { word: loose.door.add(workspace, body.text, caller.username) })
      return
    }
    // A member's handover is checked again at its turn, as the room's agent checks a task (room-service.ts · mayRunAs).
    const atTurn =
      caller.role === 'guest'
        ? async (): Promise<string | null> => {
            const verdict = await room.mayRunAs({ username: caller.username, role: 'guest' })
            return verdict.ok ? null : verdict.why
          }
        : undefined
    respondJson(response, 200, await loose.door.take(body.terminalId, body.text, caller.username, atTurn))
  } catch (error) {
    respondJson(response, 409, { error: error instanceof Error ? error.message : String(error) })
  }
}

function dropWord(response: http.ServerResponse, door: LooseDoor, workspace: string, caller: LooseCaller, id: unknown): void {
  if (typeof id !== 'number') {
    respondJson(response, 400, { error: 'No such message' })
    return
  }
  const word = door.list(workspace).loose.find((one) => one.id === id)
  // The owner keeps the room's board; a member takes back only what they said.
  if (word && caller.role === 'guest' && word.who !== caller.username) {
    respondJson(response, 403, { error: 'not_yours' })
    return
  }
  door.drop(workspace, id)
  respondJson(response, 200, { ok: true })
}

async function mayTake(
  response: http.ServerResponse,
  room: RoomService,
  door: LooseDoor,
  workspace: string,
  caller: LooseCaller,
  terminalId: unknown
): Promise<boolean> {
  if (typeof terminalId !== 'string' || door.workspaceOf(terminalId) !== workspace) {
    respondJson(response, 404, { error: 'No such agent' })
    return false
  }
  if (caller.role === 'guest' && (await room.collab())?.on !== true) {
    respondJson(response, 403, { error: 'agent_owner_only' })
    return false
  }
  return true
}

/**
 * AN AGENT'S QUESTION ANSWERED, OR ITS TURN STOPPED, BY WHOEVER IS IN THE ROOM (L446). A member's
 * act is checked as an @ is, at the moment it is applied: the owner's collaboration, the member's
 * standing, the room's state (room-service.ts · mayRunAs). It reaches only an agent of the room's
 * workspace, as an answer to its menu (menu-answer.ts: checked against its screen) or the one Esc
 * a Stop is; never other keys. The feed says who did it (LooseWords.note).
 */
async function turnAct(response: http.ServerResponse, room: RoomService, loose: RoomLoose, workspace: string, caller: LooseCaller, body: LooseBody): Promise<void> {
  const terminalId = body.terminalId
  if (typeof terminalId !== 'string' || loose.door.workspaceOf(terminalId) !== workspace) {
    respondJson(response, 404, { error: 'No such agent' })
    return
  }
  const request = body.loose === 'menu' ? parseMenuRequest(body.answer) : null
  if (body.loose === 'menu' && request === null) {
    respondJson(response, 400, { error: 'Not a menu answer' })
    return
  }
  if (caller.role === 'guest') {
    const verdict = await room.mayRunAs({ username: caller.username, role: 'guest' })
    if (!verdict.ok) {
      respondJson(response, 403, { error: verdict.why === 'collaboration_off' ? 'agent_owner_only' : verdict.why })
      return
    }
  }
  if (!room.admitPost({ username: caller.username, role: caller.role })) {
    respondJson(response, 429, { error: 'Too many messages. Wait a minute.' })
    return
  }
  if (request !== null) {
    const answered = await answerMenuRequest(terminalId, request)
    if (answered.ok) loose.door.note(terminalId, caller.username, 'answered', body.label)
    respondJson(response, 200, answered)
    return
  }
  const stop: StopAnswer = loose.stop ? await loose.stop(terminalId) : 'not_running'
  // The feed says who stopped it only when it stopped (stop-turn.ts).
  if (stop === 'stopped') loose.door.note(terminalId, caller.username, 'stopped')
  if (stop === 'stopped' || stop === 'unknown') respondJson(response, 200, { ok: true, stop })
  else respondJson(response, 409, { error: stop === 'still_running' ? 'still_running' : 'not_stopped' })
}
