import type http from 'node:http'
import { respondJson } from '../mobile-http'
import type { RoomService } from './room-service'

/**
 * A MEMBER MAKES AN AGENT FOR THEMSELVES (owner 2026-12-20: 「@之后可以prompt对应的agent或者新建agent给自己干活」).
 * The owner's box makes an agent with POST /api/terminals, a route no member may reach. A member's `@` + NEW AGENT
 * pick reaches the same maker through the room's own message route, which the guest table already opens
 * (shared/room-guest-routes.ts), so the relay and the registry learn nothing new:
 *
 *   POST /api/room/messages {make:'agent', preset, text, tune?, loose?}   201 { id, name, madeBy }
 *
 * Who made it is the door's answer (the caller's user id), never the body's; the card keeps it (`madeBy`) and every
 * view's agent row says it. A member's agent runs with the agent's full power in the room's workspace, so it stands
 * under the owner's collaboration switch (room-collab.ts) and the member's standing now, as a member's @agent does.
 * The sandbox is small (2 GB; three agents and an idle Chrome hold 728 MB): at ROOM_AGENTS_MOST live agents, the
 * owner's and the members' together, a make is refused and says the number.
 */

/** Live agents in one sandbox at most, after which a room make is refused (`agents_full`). */
export const ROOM_AGENTS_MOST = 5
/** The harnesses a member may pick: the ones the sandbox template installs (sandbox/template/build.mjs). */
export const ROOM_HARNESSES: readonly string[] = ['Claude Code', 'Codex']
/** A first prompt longer than this is refused (the chat's own limit is far under the body cap). */
export const ROOM_MAKE_TEXT_MAX = 8_000

/** What the sandbox lets the room do to make an agent. */
export interface RoomMaker {
  /** The workspace the room works in; null while it has none. */
  readonly workspaceId: () => string | null
  /** Agents with a running session in that workspace. */
  readonly liveAgents: (workspaceId: string) => number
  /** Harnesses a member may pick: an agent's, never a bare shell. */
  readonly harnesses: () => readonly string[]
  /** Make it: its card in the workspace, its first prompt given, marked as made by `madeBy`. */
  readonly make: (ask: RoomMakeAsk) => { readonly id: string; readonly name: string }
}

export interface RoomMakeAsk {
  readonly workspaceId: string
  readonly preset: string
  readonly prompt: string
  readonly madeBy: string
  readonly tune?: unknown
  /** The words waiting on the room's Active board go into its first prompt, as the owner's new agent takes them. */
  readonly loose: boolean
}

type MakeCaller = { readonly role: 'owner' | 'guest'; readonly username: string }

interface MakeBody {
  readonly make?: unknown
  readonly preset?: unknown
  readonly text?: unknown
  readonly tune?: unknown
  readonly loose?: unknown
}

/** Is this body a make? */
export function isMakeOp(body: unknown): boolean {
  return typeof body === 'object' && body !== null && !Array.isArray(body) && (body as MakeBody).make !== undefined
}

/** POST /api/room/messages with `make`: an agent made in the room's workspace for the caller. */
export async function makeWrite(
  response: http.ServerResponse,
  room: RoomService,
  caller: MakeCaller,
  body: MakeBody,
  maker: RoomMaker | null | undefined
): Promise<void> {
  const workspace = maker?.workspaceId() ?? null
  if (!maker || workspace === null) {
    respondJson(response, 404, { error: 'no_room_workspace' })
    return
  }
  const ask = readAsk(response, maker, body)
  if (ask === null) return
  if (caller.role === 'guest' && !(await mayMake(response, room, caller))) return
  if (!room.admitPost({ username: caller.username, role: caller.role })) {
    respondJson(response, 429, { error: 'Too many messages. Wait a minute.' })
    return
  }
  if (maker.liveAgents(workspace) >= ROOM_AGENTS_MOST) {
    respondJson(response, 409, { error: 'agents_full', most: ROOM_AGENTS_MOST })
    return
  }
  try {
    const made = maker.make({ ...ask, workspaceId: workspace, madeBy: caller.username })
    respondJson(response, 201, { id: made.id, name: made.name, madeBy: caller.username })
  } catch (error) {
    respondJson(response, 409, { error: error instanceof Error ? error.message : String(error) })
  }
}

function readAsk(response: http.ServerResponse, maker: RoomMaker, body: MakeBody): Omit<RoomMakeAsk, 'workspaceId' | 'madeBy'> | null {
  if (body.make !== 'agent') {
    respondJson(response, 400, { error: 'unknown_make' })
    return null
  }
  if (typeof body.preset !== 'string' || !maker.harnesses().includes(body.preset)) {
    respondJson(response, 400, { error: 'unknown_harness' })
    return null
  }
  const text = typeof body.text === 'string' ? body.text.trim() : ''
  if (!text || text.length > ROOM_MAKE_TEXT_MAX) {
    respondJson(response, 400, { error: 'bad_text' })
    return null
  }
  return { preset: body.preset, prompt: text, loose: body.loose === true, ...(body.tune !== undefined ? { tune: body.tune } : {}) }
}

/** A member makes an agent only while the owner's collaboration is on, and while still on the room's list. */
async function mayMake(response: http.ServerResponse, room: RoomService, caller: MakeCaller): Promise<boolean> {
  if ((await room.collab())?.on !== true) {
    respondJson(response, 403, { error: 'agent_owner_only' })
    return false
  }
  const standing = await room.members.confirmWrite(caller.username, room.members.readMark())
  if (standing === 'in') return true
  respondJson(response, standing === 'out' ? 401 : 503, standing === 'out' ? { error: 'removed' } : { error: 'members_unknown' })
  return false
}
